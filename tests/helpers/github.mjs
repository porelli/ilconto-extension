// Test helper: a stand-in of GitHub's API on 127.0.0.1 (never github.com):
// repositories with their branches, commits, trees and blobs in memory (one
// network, as a fork shares its objects), the Git data API calls publishing
// makes, and what submitting adds: the token's account, a file's contents,
// a fork (made in the background, as GitHub does), a new branch and a pull
// request. Synthetic tokens only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import crypto from 'node:crypto';
import http from 'node:http';

/** The SYNTHETIC token the stand-in takes, a fine-grained one's shape. */
export const TOKEN = 'github_pat_SYNTHETIC_0123456789abcdefghij';

const sha = (text) => crypto.createHash('sha1').update(text).digest('hex');

/**
 * The repository `repo` (owner/name) on branch `branch`, its files by path,
 * and `others` (each `{ branch, push, private, files }` by owner/name): the
 * token's account is `login`. A fork is first answered as not found
 * `forkDelay` times. `respond(method, path, body, token)` answers `{status,
 * json}`, as the server and the browser tests' proxy both call it.
 */
export function standInGitHub({ repo = 'alice/adapters', branch = 'main', push = true, token = TOKEN, files: start = {}, others = {}, login = 'alice', id = 7001, forkDelay = 1 } = {}) {
  const blobs = new Map();
  const trees = new Map();
  const commits = new Map();
  const repos = new Map();
  const pulls = [];
  const state = { head: null, calls: [], pulls };
  function commitOf(files, parents, message) {
    const tree = sha(JSON.stringify(files));
    trees.set(tree, { ...files });
    const made = sha(`${tree}${parents.join()}${message}`);
    commits.set(made, { tree, parents, message });
    return made;
  }
  const add = (name, { branch: b = 'main', push: p = true, private: closed = false, files = {} }) => {
    repos.set(name, { branch: b, push: p, private: closed, refs: new Map([[b, commitOf(files, [], `Initial ${name}`)]]), hidden: 0 });
  };
  add(repo, { branch, push, files: start });
  for (const [name, r] of Object.entries(others)) add(name, r);
  const main = repos.get(repo);
  Object.defineProperty(state, 'head', { get: () => main.refs.get(main.branch) });
  /** A repository's files on `ref` (its default branch by default). */
  const filesOf = (name = repo, ref) => {
    const r = repos.get(name);
    return trees.get(commits.get(r.refs.get(ref || r.branch)).tree);
  };
  function respond(method, raw, body, auth) {
    const url = new URL(raw, 'http://stand-in.invalid');
    const path = url.pathname;
    state.calls.push({ method, path, auth });
    if (auth !== `Bearer ${token}`) return { status: 401, json: { message: 'Bad credentials' } };
    if (method === 'GET' && path === '/user') return { status: 200, json: { login, id } };
    const at = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(path);
    const name = at ? at[1] : null;
    const r = name === null ? undefined : repos.get(name);
    if (r === undefined || (r.hidden > 0 && (r.hidden -= 1, true))) return { status: 404, json: { message: 'Not Found' } };
    const rest = at[2] || '';
    if (method === 'GET' && rest === '') return { status: 200, json: { full_name: name, default_branch: r.branch, private: r.private, permissions: { push: r.push } } };
    const ref = /^\/git\/ref\/heads\/(.+)$/.exec(rest);
    if (method === 'GET' && ref && r.refs.has(decodeURIComponent(ref[1]))) return { status: 200, json: { ref: `refs/heads/${ref[1]}`, object: { sha: r.refs.get(decodeURIComponent(ref[1])), type: 'commit' } } };
    const commit = /^\/git\/commits\/([0-9a-f]+)$/.exec(rest);
    if (method === 'GET' && commit && commits.has(commit[1])) return { status: 200, json: { sha: commit[1], tree: { sha: commits.get(commit[1]).tree } } };
    const content = /^\/contents\/(.+)$/.exec(rest);
    if (method === 'GET' && content) {
      const file = filesOf(name, url.searchParams.get('ref') || r.branch)[decodeURIComponent(content[1])];
      if (file === undefined) return { status: 404, json: { message: 'Not Found' } };
      return { status: 200, json: { type: 'file', encoding: 'base64', content: Buffer.from(file).toString('base64').replace(/(.{60})/g, '$1\n') } };
    }
    const json = body ? JSON.parse(body) : {};
    if (method === 'POST' && rest === '/forks') {
      const fork = `${login}/${name.split('/')[1]}`;
      if (!repos.has(fork)) repos.set(fork, { branch: r.branch, push: true, private: r.private, refs: new Map([[r.branch, r.refs.get(r.branch)]]), hidden: forkDelay });
      return { status: 202, json: { full_name: fork } };
    }
    if (method === 'POST' && rest === '/git/blobs') {
      const made = sha(`blob ${json.content}`);
      blobs.set(made, json.content);
      return { status: 201, json: { sha: made } };
    }
    if (method === 'POST' && rest === '/git/trees') {
      const tree = { ...(trees.get(json.base_tree) || {}) };
      for (const t of json.tree) tree[t.path] = blobs.get(t.sha);
      const made = sha(JSON.stringify(tree));
      trees.set(made, tree);
      return { status: 201, json: { sha: made } };
    }
    if (method === 'POST' && rest === '/git/commits') {
      const made = sha(`${json.tree}${json.parents.join()}${json.message}`);
      commits.set(made, { tree: json.tree, parents: json.parents, message: json.message });
      return { status: 201, json: { sha: made } };
    }
    if (method === 'POST' && rest === '/git/refs') {
      const b = String(json.ref).replace(/^refs\/heads\//, '');
      if (!r.push) return { status: 403, json: { message: 'Resource not accessible by personal access token' } };
      if (r.refs.has(b)) return { status: 422, json: { message: 'Reference already exists' } };
      r.refs.set(b, json.sha);
      return { status: 201, json: { ref: json.ref, object: { sha: json.sha } } };
    }
    const patch = /^\/git\/refs\/heads\/(.+)$/.exec(rest);
    if (method === 'PATCH' && patch) {
      const b = decodeURIComponent(patch[1]);
      if (!commits.get(json.sha).parents.includes(r.refs.get(b))) return { status: 422, json: { message: 'Update is not a fast forward' } };
      r.refs.set(b, json.sha);
      return { status: 200, json: { object: { sha: json.sha } } };
    }
    if (method === 'POST' && rest === '/pulls') {
      const [owner, b] = String(json.head).includes(':') ? String(json.head).split(':') : [name.split('/')[0], json.head];
      const from = [...repos.keys()].find((k) => k.split('/')[0] === owner && repos.get(k).refs.has(b));
      if (from === undefined || !r.refs.has(json.base)) return { status: 422, json: { message: 'Validation Failed' } };
      const number = pulls.length + 1;
      pulls.push({ number, repo: name, from, branch: b, base: json.base, title: json.title, body: json.body, files: filesOf(from, b), message: commits.get(repos.get(from).refs.get(b)).message });
      return { status: 201, json: { number, html_url: `https://github.com/${name}/pull/${number}` } };
    }
    return { status: 404, json: { message: 'Not Found' } };
  }
  return { state, respond, files: () => filesOf(), filesOf, repos, pulls, message: () => commits.get(state.head).message };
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
