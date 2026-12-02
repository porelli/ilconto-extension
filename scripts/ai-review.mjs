#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// The AI review of a submission (ADR-1183 decision 5), run by the `ai-review`
// job on the project's own self-hosted runner, only when a maintainer labels
// the pull request `ai-review` (.github/workflows/ai-review.yml).
//
//   node scripts/ai-review.mjs --base <commit> --head <commit> \
//     --url <the runner's model, a loopback address> --model <name> --out <file>
//
// It reads the pull request's diff as text (its code is never run), asks the
// model on the runner, through the OpenAI-compatible chat completions API
// local servers speak (llama.cpp, Ollama, vLLM), to go through the fixed
// checklist in docs/submission-review.md, and writes the comment the job
// posts: each thing it flagged, by checklist item, file and line, under
// "flags only: a maintainer decides". It never approves and never fails the
// check: a model that can't be reached or answers nothing readable is said
// in the comment. The model's address must be on this machine (127.0.0.1,
// ::1 or localhost): no cloud model, and no key is read or sent, ever.
// Nothing but Node's own modules: the job runs it from the base branch
// without installing anything.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CHECKLIST = 'docs/submission-review.md';
/** The most of a diff the model is given (characters); the rest is said to be cut. */
export const DIFF_CHARS = 200_000;
/** How long the model may take to answer. */
export const ANSWER_MS = 15 * 60 * 1000;
/** The checklist's items, as docs/submission-review.md numbers them. */
export const ITEMS = ['undeclared-hosts', 'writes', 'secrets-into-outputs', 'obfuscated-code', 'network-outside-ctx', 'real-looking-fixtures'];
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The model's address, checked: http(s) on this machine, no user or password; else a refusal. */
export function modelUrl(text) {
  let url;
  try {
    url = new URL(String(text || '').trim());
  } catch {
    throw new Error('--url: not an address (the chat completions endpoint of the model on this runner)');
  }
  if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK.has(url.hostname) || url.username !== '' || url.password !== '') {
    throw new Error(`--url: ${url.protocol}//${url.host} isn't this machine: the AI review asks only a model on the project's own runner (127.0.0.1, ::1 or localhost)`);
  }
  return url.href;
}

/** The messages the model is given: its task and the checklist, then the diff (cut to DIFF_CHARS). */
export function messagesOf(diff, checklist) {
  const cut = diff.length > DIFF_CHARS;
  return [
    {
      role: 'system',
      content: [
        "You review a pull request that submits a browser-extension adapter to Il Conto's catalogue.",
        'Go through every item of the checklist below and flag what the diff gives reason to look at.',
        'You flag only: you never approve or reject; a maintainer decides.',
        `Answer with JSON only: {"findings": [{"item": one of ${JSON.stringify(ITEMS)}, "file": "<path>", "line": <number or null>, "note": "<one sentence>"}]}, an empty list when nothing is to be flagged.`,
        '',
        checklist,
      ].join('\n'),
    },
    { role: 'user', content: `The pull request's diff${cut ? ` (its first ${DIFF_CHARS} characters; the rest is cut)` : ''}:\n\n${cut ? diff.slice(0, DIFF_CHARS) : diff}` },
  ];
}

/** The model's findings read from its answer `text` (JSON, perhaps in a code fence): each `{item, file, line, note}`; null when nothing reads. */
export function findingsOf(text) {
  const body = String(text || '').replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
  let json;
  try {
    json = JSON.parse(body);
  } catch {
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    try {
      json = start >= 0 && end > start ? JSON.parse(body.slice(start, end + 1)) : null;
    } catch {
      json = null;
    }
  }
  if (json === null || typeof json !== 'object' || !Array.isArray(json.findings)) return null;
  return json.findings.filter((f) => f && typeof f === 'object' && typeof f.note === 'string' && f.note.trim() !== '').map((f) => ({
    item: ITEMS.includes(f.item) ? f.item : 'other',
    file: typeof f.file === 'string' ? f.file.slice(0, 300) : '',
    line: Number.isInteger(f.line) && f.line > 0 ? f.line : null,
    note: f.note.trim().replace(/\s+/g, ' ').slice(0, 500),
  }));
}

/** Asks the model at `url` (`model`) the `messages`: its answer's text. */
export async function ask(url, model, messages, fetchFn = fetch, ms = ANSWER_MS) {
  const response = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages, temperature: 0, stream: false }),
    signal: AbortSignal.timeout(ms),
  });
  if (!response.ok) throw new Error(`the model answered ${response.status}`);
  const json = await response.json();
  const content = json && Array.isArray(json.choices) && json.choices[0] && json.choices[0].message ? json.choices[0].message.content : undefined;
  if (typeof content !== 'string') throw new Error("the model's answer holds no message");
  return content;
}

/** The comment the job posts: flags only, by checklist item; or why the review couldn't run. */
export function commentOf({ findings, model, failure = null }) {
  const head = ['## AI review: flags only, a maintainer decides', '', `The model \`${model}\` on the project's own runner went through the checklist in \`${CHECKLIST}\`. It never approves or rejects, and this check never fails for what it says.`, ''];
  if (failure !== null) return [...head, `**It couldn't review this time:** ${failure}. Review by hand, or label \`ai-review\` again.`, ''].join('\n');
  if (findings === null) return [...head, "**Its answer didn't read as findings.** Review by hand, or label `ai-review` again.", ''].join('\n');
  if (findings.length === 0) return [...head, 'Nothing flagged. That is no approval: review it as any submission.', ''].join('\n');
  return [...head, ...findings.map((f) => `- **${f.item}** \`${f.file}${f.line ? `:${f.line}` : ''}\`: ${f.note}`), ''].join('\n');
}

/** `git diff base head`, as text. */
export function diffOf(base, head, root = ROOT) {
  return execFileSync('git', ['diff', '--no-color', '--no-ext-diff', base, head], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** The command line (see the header). Answers the exit code: 0 once the comment is written, whatever it says. */
export async function main(argv, { root = ROOT, log = console.log, error = console.error, fetchFn = fetch, diff = diffOf } = {}) {
  let values;
  let url;
  try {
    ({ values } = parseArgs({ args: argv, options: { base: { type: 'string' }, head: { type: 'string' }, url: { type: 'string' }, model: { type: 'string' }, out: { type: 'string' } } }));
    for (const name of ['base', 'head', 'model', 'out']) if (!values[name]) throw new Error(`--${name} is needed`);
    url = modelUrl(values.url);
  } catch (e) {
    error(e.message);
    return 2;
  }
  const checklist = fs.readFileSync(path.join(root, CHECKLIST), 'utf8');
  let comment;
  try {
    const answer = await ask(url, values.model, messagesOf(diff(values.base, values.head, root), checklist), fetchFn);
    comment = commentOf({ findings: findingsOf(answer), model: values.model });
  } catch (e) {
    comment = commentOf({ findings: null, model: values.model, failure: e.message });
  }
  fs.writeFileSync(values.out, comment);
  log(comment);
  return 0;
}

/* node:coverage ignore next 3 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
