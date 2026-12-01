// Test helper: a stand-in of GitHub's API on 127.0.0.1 (never github.com):
// one repository's default branch, its commits, trees and blobs in memory,
// the Git data API calls publishing makes, and a token it takes. Synthetic
// tokens only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import crypto from 'node:crypto';
import http from 'node:http';

/** The SYNTHETIC token the stand-in takes, a fine-grained one's shape. */
export const TOKEN = 'github_pat_SYNTHETIC_0123456789abcdefghij';

const sha = (text) => crypto.createHash('sha1').update(text).digest('hex');

/**
 * The repository `repo` (owner/name) on branch `branch`, its files by path.
 * `respond(method, path, body, token)` answers `{status, json}`, as the
 * server and the browser tests' proxy both call it.
 */
export function standInGitHub({ repo = 'alice/adapters', branch = 'main', push = true, token = TOKEN } = {}) {
  const blobs = new Map();
  const trees = new Map();
  const commits = new Map();
  const root = sha('root');
  trees.set(root, {});
  const first = sha('first');
  commits.set(first, { tree: root, parents: [], message: 'Initial' });
  const state = { head: first, calls: [] };
  const files = () => trees.get(commits.get(state.head).tree);
  function respond(method, path, body, auth) {
    state.calls.push({ method, path, auth });
    if (auth !== `Bearer ${token}`) return { status: 401, json: { message: 'Bad credentials' } };
    const base = `/repos/${repo}`;
    if (!path.startsWith(base)) return { status: 404, json: { message: 'Not Found' } };
    const rest = path.slice(base.length);
    if (method === 'GET' && rest === '') return { status: 200, json: { full_name: repo, default_branch: branch, private: false, permissions: { push } } };
    if (method === 'GET' && rest === `/git/ref/heads/${branch}`) return { status: 200, json: { ref: `refs/heads/${branch}`, object: { sha: state.head, type: 'commit' } } };
    const commit = /^\/git\/commits\/([0-9a-f]+)$/.exec(rest);
    if (method === 'GET' && commit && commits.has(commit[1])) return { status: 200, json: { sha: commit[1], tree: { sha: commits.get(commit[1]).tree } } };
    const json = body ? JSON.parse(body) : {};
    if (method === 'POST' && rest === '/git/blobs') {
      const id = sha(`blob ${json.content}`);
      blobs.set(id, json.content);
      return { status: 201, json: { sha: id } };
    }
    if (method === 'POST' && rest === '/git/trees') {
      const tree = { ...(trees.get(json.base_tree) || {}) };
      for (const t of json.tree) tree[t.path] = blobs.get(t.sha);
      const id = sha(JSON.stringify(tree));
      trees.set(id, tree);
      return { status: 201, json: { sha: id } };
    }
    if (method === 'POST' && rest === '/git/commits') {
      const id = sha(`${json.tree}${json.parents.join()}${json.message}`);
      commits.set(id, { tree: json.tree, parents: json.parents, message: json.message });
      return { status: 201, json: { sha: id } };
    }
    if (method === 'PATCH' && rest === `/git/refs/heads/${branch}`) {
      if (!commits.get(json.sha).parents.includes(state.head)) return { status: 422, json: { message: 'Update is not a fast forward' } };
      state.head = json.sha;
      return { status: 200, json: { object: { sha: json.sha } } };
    }
    return { status: 404, json: { message: 'Not Found' } };
  }
  return { state, respond, files, message: () => commits.get(state.head).message };
}

/** The stand-in served over http on 127.0.0.1: `{ api, close, github }`. */
export async function serveGitHub(options) {
  const github = standInGitHub(options);
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const got = github.respond(req.method, req.url, Buffer.concat(chunks).toString('utf8'), req.headers.authorization);
      res.writeHead(got.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(got.json));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { github, api: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}
