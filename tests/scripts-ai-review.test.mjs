// The AI review of a submission (scripts/ai-review.mjs and
// .github/workflows/ai-review.yml, ADR-1183 decision 5): only a model on the
// runner itself, asked with the checklist and the diff, no key sent; its
// flags read and commented, never deciding; a model that fails said, the
// check still passing; and the workflow holding the review to a maintainer's
// `ai-review` label, the project's own runner and the base branch's code,
// skipped with a note otherwise, with no secret anywhere. Against a scripted
// stand-in model on 127.0.0.1, never a real one. Synthetic only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import * as review from '../scripts/ai-review.mjs';
import { ROOT } from './helpers/runner.mjs';

const temps = [];
after(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-ai-review-'));
  temps.push(dir);
  return dir;
};
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** A scripted stand-in of a local model's chat completions endpoint: answers `answer(body)`, records what it was sent. */
async function standInModel(answer) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      seen.push({ url: req.url, headers: req.headers, body });
      const [status, json] = answer(body);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(json));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${server.address().port}/v1/chat/completions`, close: () => new Promise((r) => server.close(r)) };
}
const said = (content) => [200, { choices: [{ message: { role: 'assistant', content } }] }];

test("only a model on the runner itself: a loopback address, no user or password", () => {
  for (const ok of ['http://127.0.0.1:8080/v1/chat/completions', 'http://localhost:11434/v1/chat/completions', 'https://[::1]/v1/chat/completions']) assert.equal(review.modelUrl(ok), new URL(ok).href);
  for (const bad of ['https://api.example.com/v1/chat/completions', 'http://10.0.0.5/v1', 'http://u:p@127.0.0.1/v1', 'ftp://127.0.0.1/', 'file:///tmp/x']) {
    assert.throws(() => review.modelUrl(bad), /isn't this machine: the AI review asks only a model on the project's own runner/, bad);
  }
  assert.throws(() => review.modelUrl(''), /not an address/);
});

test('the model is asked the checklist with the diff, cut when it is long; its findings read, whatever it wraps them in', () => {
  const [system, user] = review.messagesOf('diff --git a/x b/x\n+code\n', '1. **undeclared-hosts**');
  assert.match(system.content, /You flag only: you never approve or reject; a maintainer decides\./);
  assert.match(system.content, /1\. \*\*undeclared-hosts\*\*$/);
  assert.equal(user.content, "The pull request's diff:\n\ndiff --git a/x b/x\n+code\n");
  const long = review.messagesOf('x'.repeat(review.DIFF_CHARS + 10), '')[1].content;
  assert.match(long, /its first 200000 characters; the rest is cut/);
  assert.equal(long.length, `The pull request's diff (its first ${review.DIFF_CHARS} characters; the rest is cut):\n\n`.length + review.DIFF_CHARS);
  const one = { item: 'writes', file: 'adapters/x/adapter.js', line: 12, note: ' Sends a   POST it does not declare. ' };
  assert.deepEqual(review.findingsOf(JSON.stringify({ findings: [one] })), [{ item: 'writes', file: 'adapters/x/adapter.js', line: 12, note: 'Sends a POST it does not declare.' }]);
  assert.deepEqual(review.findingsOf(`\`\`\`json\n${JSON.stringify({ findings: [] })}\n\`\`\``), []);
  assert.deepEqual(review.findingsOf(`Here you are: ${JSON.stringify({ findings: [{ item: 'made-up', file: 7, line: 0, note: 'n' }, { note: '' }, null] })} done`), [{ item: 'other', file: '', line: null, note: 'n' }]);
  for (const bad of ['no json', '{"findings": 3}', 'a { broken } b', null]) assert.equal(review.findingsOf(bad), null, String(bad));
});

test('the comment: flags only, by checklist item; nothing flagged is no approval; a failure said', () => {
  const flagged = review.commentOf({ findings: [{ item: 'writes', file: 'a.js', line: 3, note: 'n' }, { item: 'other', file: 'b.json', line: null, note: 'm' }], model: 'local-model' });
  assert.match(flagged, /^## AI review: flags only, a maintainer decides\n\nThe model `local-model` on the project's own runner went through the checklist in `docs\/submission-review\.md`\. It never approves or rejects, and this check never fails for what it says\.\n\n- \*\*writes\*\* `a\.js:3`: n\n- \*\*other\*\* `b\.json`: m\n$/);
  assert.match(review.commentOf({ findings: [], model: 'm' }), /Nothing flagged\. That is no approval/);
  assert.match(review.commentOf({ findings: null, model: 'm' }), /didn't read as findings\.\*\* Review by hand/);
  assert.match(review.commentOf({ findings: null, model: 'm', failure: 'the model answered 500' }), /\*\*It couldn't review this time:\*\* the model answered 500\. Review by hand/);
});

test('asked of a stand-in model on 127.0.0.1: the checklist, the diff, no key; the comment written, the exit 0 whatever it says', async () => {
  const model = await standInModel((body) => said(JSON.stringify({ findings: [{ item: 'network-outside-ctx', file: 'adapters/x/adapter.js', line: 4, note: 'Calls fetch directly.' }] }), body));
  try {
    const out = path.join(temp(), 'comment.md');
    const logs = [];
    const code = await review.main(['--base', 'b', '--head', 'h', '--url', model.url, '--model', 'local-model', '--out', out], {
      log: (l) => logs.push(l), diff: (base, head) => `diff ${base}..${head}\n+fetch('https://elsewhere.example/')\n`,
    });
    assert.equal(code, 0);
    const [asked] = model.seen;
    assert.equal(asked.url, '/v1/chat/completions');
    assert.equal(asked.headers.authorization, undefined, 'no key, ever');
    assert.deepEqual([asked.body.model, asked.body.temperature, asked.body.stream], ['local-model', 0, false]);
    assert.ok(asked.body.messages[0].content.includes(read(review.CHECKLIST)), 'the checklist as the repository has it');
    assert.match(asked.body.messages[1].content, /diff b\.\.h\n\+fetch/);
    assert.match(fs.readFileSync(out, 'utf8'), /- \*\*network-outside-ctx\*\* `adapters\/x\/adapter\.js:4`: Calls fetch directly\.\n$/);
    assert.equal(logs[0], fs.readFileSync(out, 'utf8'));
  } finally {
    await model.close();
  }
  // A model that fails, answers no message, or can't be reached: said, still 0.
  for (const [answer, why] of [[() => [500, {}], /the model answered 500/], [() => [200, { choices: [] }], /holds no message/]]) {
    const failing = await standInModel(answer);
    try {
      const out = path.join(temp(), 'c.md');
      assert.equal(await review.main(['--base', 'b', '--head', 'h', '--url', failing.url, '--model', 'm', '--out', out], { log: () => {}, diff: () => '' }), 0);
      assert.match(fs.readFileSync(out, 'utf8'), why);
    } finally {
      await failing.close();
    }
  }
  const out = path.join(temp(), 'c.md');
  assert.equal(await review.main(['--base', 'b', '--head', 'h', '--url', 'http://127.0.0.1:9/v1', '--model', 'm', '--out', out], { log: () => {}, diff: () => '' }), 0);
  assert.match(fs.readFileSync(out, 'utf8'), /It couldn't review this time/);
  // What it needs, and a model elsewhere: refused before anything is asked.
  const errors = [];
  assert.equal(await review.main(['--base', 'b', '--head', 'h', '--model', 'm', '--out', out, '--url', 'https://api.example.com/v1'], { error: (e) => errors.push(e) }), 2);
  assert.match(errors.at(-1), /isn't this machine/);
  assert.equal(await review.main(['--base', 'b'], { error: (e) => errors.push(e) }), 2);
  assert.match(errors.at(-1), /--head is needed/);
  assert.equal(await review.main(['--what'], { error: (e) => errors.push(e) }), 2);
  // The model's own time limit holds.
  const slow = { ok: true, json: async () => ({}) };
  await assert.rejects(review.ask('http://127.0.0.1:9/', 'm', [], async (u, init) => {
    assert.ok(init.signal instanceof AbortSignal);
    return slow;
  }, 1), /holds no message/);
});

test("the diff is git's, between the base and the pull request's head", () => {
  const root = temp();
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  fs.writeFileSync(path.join(root, 'a.txt'), 'two\n');
  git('commit', '-q', '-am', 'head');
  assert.match(review.diffOf('HEAD~1', 'HEAD', root), /-one\n\+two\n/);
});

test('the workflow: the review only on a maintainer\'s ai-review label, on the project\'s runner, from the base branch, no secret; skipped with a note otherwise', () => {
  const flow = read('.github/workflows/ai-review.yml');
  // Started by a label, as the base branch's workflow (a fork's pull request never starts it by itself).
  assert.match(flow, /^on:\n {2}pull_request_target:\n {4}types: \[labeled\]\n/m);
  const job = (name) => {
    const at = flow.indexOf(`\n  ${name}:\n`);
    assert.ok(at > 0, name);
    const rest = flow.slice(at + 1);
    const next = rest.slice(1).search(/\n {2}[a-z][a-z-]*:\n/);
    return next < 0 ? rest : rest.slice(0, next + 1);
  };
  const ai = job('ai-review');
  assert.match(ai, /\n {4}if: github\.event\.label\.name == 'ai-review' && vars\.AI_REVIEW_RUNNER == 'true'\n/);
  assert.match(ai, /\n {4}runs-on: \[self-hosted, ilconto-ai-review\]\n/);
  assert.match(ai, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}\n {10}persist-credentials: false\n/, 'the base branch checked out, not the pull request');
  assert.match(ai, /node scripts\/ai-review\.mjs --base "\$BASE" --head "\$HEAD" --url "\$AI_REVIEW_URL"/);
  assert.doesNotMatch(ai, /npm|head\.ref|pull_request\.head\.sha \}\}\n {10}persist/, 'nothing of the pull request installed or checked out');
  const skipped = job('ai-review-skipped');
  assert.match(skipped, /\n {4}if: github\.event\.label\.name == 'ai-review' && vars\.AI_REVIEW_RUNNER != 'true'\n/);
  assert.match(skipped, /runs-on: ubuntu-latest/);
  assert.match(skipped, /AI review: skipped/);
  assert.match(skipped, /GITHUB_STEP_SUMMARY/);
  // No cloud key, ever: no secret read anywhere in it, only the job's own token to comment.
  assert.doesNotMatch(flow, /secrets\./);
  assert.match(flow, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(flow, /^permissions:\n {2}contents: read\n/m);
  // The pull request's own checks: the submission job on pull requests only, saying whether the review was asked for.
  const ci = read('.github/workflows/ci.yml');
  assert.match(ci, /\n {2}submission:\n {4}if: github\.event_name == 'pull_request'\n/);
  assert.match(ci, /AI_REVIEW: \$\{\{ contains\(github\.event\.pull_request\.labels\.\*\.name, 'ai-review'\) \}\}/);
  assert.match(ci, /node scripts\/submission\.mjs --base "\$BASE" --head "\$HEAD" \$ai/);
  // actionlint knows the project's runner.
  assert.match(read('.github/actionlint.yaml'), /self-hosted-runner:\n {2}labels:\n {4}- ilconto-ai-review\n/);
});
