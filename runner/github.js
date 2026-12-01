// Il Conto extension: publishing to a GitHub repository of the person's,
// optional (ADR-1182 decision 3).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The person pastes a fine-grained token for one repository of theirs, with
// contents read and write (the plan's decision of 2026-11-30: no OAuth app
// of the project's yet). It is kept encrypted under the same passphrase as
// the signing key (runner/keys.js's `seal`) and used only by the publishing
// page, only to commit the repository's files to its default branch through
// GitHub's Git data API: the branch's commit, one blob per file, a tree on
// the last one, a commit, the branch moved to it. Nothing else is asked of
// GitHub, and no run reaches it (runner/guard.js refuses an adapter naming
// it, and a run blocks the extension's own pages' requests). Others add the
// repository's raw files' https address; its issues are its feedback
// address (ADR-1184). "Forget GitHub" deletes the token here; GitHub's page
// for fine-grained tokens revokes it there.
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoGitHub = api;
})(globalThis, (I18n) => {
  'use strict';

  /** GitHub's API, the only host it reaches (a stand-in on 127.0.0.1 in tests). */
  const API = 'https://api.github.com';
  /** Where a fine-grained token is made, and revoked. */
  const TOKENS = 'https://github.com/settings/personal-access-tokens';
  /** A repository's `owner/name`, as GitHub allows them. */
  const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
  /** The largest answer read from GitHub. */
  const ANSWER_BYTES = 1024 * 1024;

  const fail = (code, word, params) => I18n.fail(code, word, params);

  /** `owner/name` checked, or a refusal. */
  function repositoryOf(text) {
    const repo = String(text || '').trim().replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '');
    if (!REPOSITORY.test(repo) || repo.split('/')[1].startsWith('.')) throw fail('repository_invalid', 'error_github_repository');
    return repo;
  }

  /** The https address others add: the branch's raw files (served with no sign-in for a public repository). */
  const rawAddress = (repo, branch) => `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/`;
  /** The repository's issues: where "Works for me" opens (ADR-1184 decision 3). */
  const issuesAddress = (repo) => `https://github.com/${repo}/issues`;

  /** GitHub over `env`: { fetch, api (its base, API by default) }. */
  function createGitHub(env) {
    const base = env.api || API;

    async function call(token, method, path, body) {
      let response;
      try {
        response = await env.fetch(`${base}${path}`, {
          method,
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          headers: {
            accept: 'application/vnd.github+json',
            authorization: `Bearer ${token}`,
            'x-github-api-version': '2022-11-28',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch (error) {
        throw fail('unreachable', 'error_github_unreachable', { why: error.message });
      }
      const text = await response.text();
      if (text.length > ANSWER_BYTES) throw fail('answer_invalid', 'error_github_answer');
      if (response.status === 401) throw fail('token_refused', 'error_github_token');
      if (response.status === 403 || response.status === 404) throw fail('denied', 'error_github_denied', { status: response.status });
      if (!response.ok) throw fail('failed', 'error_github_failed', { status: response.status });
      try {
        return JSON.parse(text);
      } catch {
        throw fail('answer_invalid', 'error_github_answer');
      }
    }

    return {
      /**
       * Checks that `token` may write repository `repo`'s contents: its
       * default branch and whether it is public.
       */
      async check(token, repo) {
        const got = await call(token, 'GET', `/repos/${repo}`);
        if (!got || !got.permissions || got.permissions.push !== true) throw fail('denied', 'error_github_no_write', { repo });
        if (typeof got.default_branch !== 'string' || got.default_branch === '') throw fail('answer_invalid', 'error_github_answer');
        return { branch: got.default_branch, private: got.private === true };
      },
      /**
       * Commits `files` (text by path) to `repo`'s `branch` on top of its
       * last commit, as one commit with `message`: answers its SHA.
       */
      async commit(token, repo, branch, files, message) {
        const ref = `/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`;
        const head = await call(token, 'GET', `/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
        const parent = head && head.object && head.object.sha;
        const last = await call(token, 'GET', `/repos/${repo}/git/commits/${parent}`);
        const tree = [];
        for (const [path, content] of Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))) {
          const blob = await call(token, 'POST', `/repos/${repo}/git/blobs`, { content, encoding: 'utf-8' });
          tree.push({ path, mode: '100644', type: 'blob', sha: blob.sha });
        }
        const made = await call(token, 'POST', `/repos/${repo}/git/trees`, { base_tree: last.tree.sha, tree });
        const commit = await call(token, 'POST', `/repos/${repo}/git/commits`, { message, tree: made.sha, parents: [parent] });
        await call(token, 'PATCH', ref, { sha: commit.sha, force: false });
        return commit.sha;
      },
    };
  }

  return { API, TOKENS, REPOSITORY, repositoryOf, rawAddress, issuesAddress, createGitHub };
});
