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
//
// Submitting (ADR-1183 decision 2) uses the same token on the extension's
// repository: its branch made there when the token may push to it (a
// maintainer), else on the person's fork of it; the files committed on the
// repository's default branch, and a pull request opened from that branch.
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
  /** How many times, a second apart, a new fork is looked for before giving up (GitHub makes it in the background). */
  const FORK_TRIES = 30;
  /** A branch name taken: another one tried with a number after it, so many times. */
  const BRANCH_TRIES = 5;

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

    const sleep = env.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));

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
      if (response.status === 403 || response.status === 404) throw Object.assign(fail('denied', 'error_github_denied', { status: response.status }), { status: response.status });
      if (response.status === 422) throw fail('unprocessable', 'error_github_failed', { status: response.status });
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
      /** What the token may do on `repo`: its default branch, whether it may push there, whether it is private. */
      async about(token, repo) {
        const got = await call(token, 'GET', `/repos/${repo}`);
        if (!got || typeof got.default_branch !== 'string' || got.default_branch === '') throw fail('answer_invalid', 'error_github_answer');
        return { branch: got.default_branch, push: Boolean(got.permissions && got.permissions.push === true), private: got.private === true };
      },
      /** The token's account: its login and id, for a commit's sign-off by GitHub's own no-reply address. */
      async user(token) {
        const got = await call(token, 'GET', '/user');
        if (!got || typeof got.login !== 'string' || !Number.isInteger(got.id)) throw fail('answer_invalid', 'error_github_answer');
        return { login: got.login, id: got.id, noreply: `${got.id}+${got.login}@users.noreply.github.com` };
      },
      /** The text of `path` on `repo`'s `branch`, or null when it has none. */
      async text(token, repo, branch, path) {
        let got;
        try {
          got = await call(token, 'GET', `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(branch)}`);
        } catch (error) {
          if (error.status === 404) return null;
          throw error;
        }
        if (!got || got.encoding !== 'base64' || typeof got.content !== 'string') throw fail('answer_invalid', 'error_github_answer');
        const binary = atob(got.content.replace(/\s+/g, ''));
        return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
      },
      /**
       * The person's fork of `repo` (`owner/name`), made if they have none:
       * GitHub answers at once and makes it in the background, so it is
       * looked for until it answers.
       */
      async fork(token, repo) {
        const made = await call(token, 'POST', `/repos/${repo}/forks`, { default_branch_only: true });
        const name = made && typeof made.full_name === 'string' ? repositoryOf(made.full_name) : null;
        if (name === null) throw fail('answer_invalid', 'error_github_answer');
        for (let tries = 1; ; tries += 1) {
          try {
            await call(token, 'GET', `/repos/${name}`);
            return name;
          } catch (error) {
            if (error.status !== 404 || tries >= FORK_TRIES) throw error;
            await sleep(1000);
          }
        }
      },
      /**
       * Commits `files` (text by path) on top of commit `base` of `repo`, as
       * one commit with `message`, on a new branch named `branch` (or
       * `branch-2`... when that one is taken): answers `{ branch, commit }`.
       */
      async branch(token, repo, base, files, message, branch) {
        const last = await call(token, 'GET', `/repos/${repo}/git/commits/${base}`);
        const tree = [];
        for (const [path, content] of Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))) {
          const blob = await call(token, 'POST', `/repos/${repo}/git/blobs`, { content, encoding: 'utf-8' });
          tree.push({ path, mode: '100644', type: 'blob', sha: blob.sha });
        }
        const made = await call(token, 'POST', `/repos/${repo}/git/trees`, { base_tree: last.tree.sha, tree });
        const commit = await call(token, 'POST', `/repos/${repo}/git/commits`, { message, tree: made.sha, parents: [base] });
        for (let tries = 1; ; tries += 1) {
          const name = tries === 1 ? branch : `${branch}-${tries}`;
          try {
            await call(token, 'POST', `/repos/${repo}/git/refs`, { ref: `refs/heads/${name}`, sha: commit.sha });
            return { branch: name, commit: commit.sha };
          } catch (error) {
            if (error.code !== 'unprocessable' || tries >= BRANCH_TRIES) throw error;
          }
        }
      },
      /** The commit `branch` of `repo` is at. */
      async head(token, repo, branch) {
        const got = await call(token, 'GET', `/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
        const sha = got && got.object && got.object.sha;
        if (typeof sha !== 'string') throw fail('answer_invalid', 'error_github_answer');
        return sha;
      },
      /** Opens a pull request on `repo` from `head` (`branch`, or `owner:branch` from a fork) into `base`: its address and number. */
      async pull(token, repo, { title, body, head, base }) {
        const got = await call(token, 'POST', `/repos/${repo}/pulls`, { title, body, head, base, maintainer_can_modify: true });
        if (!got || typeof got.html_url !== 'string' || !Number.isInteger(got.number)) throw fail('answer_invalid', 'error_github_answer');
        return { url: got.html_url, number: got.number };
      },
    };
  }

  return { API, TOKENS, REPOSITORY, FORK_TRIES, BRANCH_TRIES, repositoryOf, rawAddress, issuesAddress, createGitHub };
});
