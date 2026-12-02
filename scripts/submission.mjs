#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// CI's `submission` job (ADR-1183 decision 4): what a pull request's new
// adapters add, for the reviewer, and the scans their files must pass.
//
//   node scripts/submission.mjs --base <commit> [--head <commit>]
//
// Every folder of adapters/ the pull request adds (its adapter.json new since
// `base`) is a submission. For each it lists, against the repository's other
// adapters: its hosts (each said new when no other adapter reaches it), its
// institutions, its writes, the capabilities that need trust and the others
// (each with how many other adapters have it), and its third parties. Then
// every file of it goes through Il Conto's pinned `check_fixture`
// (vendor/ilconto/recipe-adapter.js, ADR-1136, with no `seen`: CI never has
// the person's page; expected.json's file digests aside, which are the run's
// own) and the token rule publishing holds a synthetic site to
// (runner/publishing.js: a secret's value, a bearer token or a JWT must be
// marked SYNTHETIC). A finding in its synthetic site (pages/, harness.json,
// expected.json) fails the job; one in adapter.js or adapter.json is listed
// for the reviewer only, as code names the page's labels and paths (as the
// extension's own scans leave code out, ADR-1180's as-built notes; the
// bundled adapters' code would fail it too). The report goes to standard
// output and, in GitHub Actions, to the job's summary ($GITHUB_STEP_SUMMARY).
// It also says whether the AI review was asked for: only a maintainer's
// `ai-review` label starts it (.github/workflows/ai-review.yml).

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { tokenProblems } = require('../runner/publishing.js');

/** The capabilities flagged "needs trust" wherever an adapter is named (the design, "The guards"). */
export const TRUST = ['page_script', 'capture_header'];
/** A synthetic site's files: a finding in one fails the job. */
const SITE = (file) => file.startsWith('pages/') || file === 'harness.json' || file === 'expected.json';

/** Il Conto's pinned checks, loaded once into a context of their own (as the extension's pages load them). */
let loaded = null;
export function shape(root = ROOT) {
  if (loaded === null) {
    const context = vm.createContext({ URL, URLSearchParams, TextEncoder, TextDecoder, console });
    for (const file of ['adapter-runtime.js', 'recipe-adapter.js']) vm.runInContext(fs.readFileSync(path.join(root, 'vendor/ilconto', file), 'utf8'), context);
    loaded = context.IlContoRecipeAdapter;
  }
  return loaded;
}

const hostOf = (h) => (typeof h === 'string' ? h : h.host);

/** Every file of `dir` by its path in it, as text; files that aren't UTF-8 text listed apart. */
export function folderFiles(dir) {
  const files = {};
  const binary = [];
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((x) => x.isFile())) {
    const name = path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/');
    try {
      files[name] = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(path.join(dir, name)));
    } catch {
      binary.push(name);
    }
  }
  return { files, binary: binary.sort() };
}

/** What `manifest` adds against `others` (the other adapters' manifests). */
export function addsOf(manifest, others) {
  const reached = new Set(others.flatMap((m) => (m.hosts || []).map(hostOf)));
  const count = (cap) => others.filter((m) => m.capabilities && m.capabilities[cap]).length;
  const caps = Object.keys(manifest.capabilities || {}).sort();
  return {
    hosts: (manifest.hosts || []).map((h) => ({ host: hostOf(h), purpose: typeof h === 'string' ? null : h.purpose, new: !reached.has(hostOf(h)) })),
    institutions: (manifest.institutions || []).map((i) => `${i.name} (${i.domain})`),
    writes: (manifest.writes || []).map((w) => `${w.method} ${w.url}${w.graphql ? ' (GraphQL queries)' : ''}`),
    trust: caps.filter((c) => TRUST.includes(c)).map((c) => ({ capability: c, others: count(c) })),
    capabilities: caps.filter((c) => !TRUST.includes(c)).map((c) => ({ capability: c, others: count(c) })),
    thirdParties: (manifest.third_parties || []).map((t) => `${t.domain}: ${t.purpose}`),
  };
}

/**
 * `files` with expected.json's file digests (`files[].sha256`, the SHA-256 of
 * what the synthetic run saved, which the harness computes) left out of the
 * scan: a digest reads as a token to check_fixture, and is no page's value.
 */
export function withoutDigests(files) {
  if (typeof files['expected.json'] !== 'string') return files;
  let expected;
  try {
    expected = JSON.parse(files['expected.json']);
  } catch {
    return files;
  }
  if (!expected || !Array.isArray(expected.files)) return files;
  const shown = { ...expected, files: expected.files.map((f) => (f && typeof f === 'object' && /^[0-9a-f]{64}$/.test(f.sha256) ? { ...f, sha256: '<sha256>' } : f)) };
  return { ...files, 'expected.json': JSON.stringify(shown, null, 2) };
}

/** The scans of a submission's `files`: each finding `{file, rule, fails}`, `fails` for its synthetic site's. */
export async function scan(files, checks = shape()) {
  const leaks = (await checks.checkFixture(Object.entries(withoutDigests(files)).map(([p, text]) => ({ path: p, text })), []))
    .map((l) => ({ file: l.field, rule: l.rule }));
  const site = Object.fromEntries(Object.entries(files).filter(([f]) => SITE(f)));
  const found = [...leaks, ...tokenProblems(site)];
  return found.map((f) => ({ ...f, fails: SITE(f.file) })).sort((a, b) => (a.file === b.file ? (a.rule < b.rule ? -1 : 1) : a.file < b.file ? -1 : 1));
}

/** The folders of adapters/ whose adapter.json `changed` (paths since the base, each with git's status) adds. */
export function addedFolders(changes) {
  return [...new Set(changes.filter((c) => c.status === 'A' && /^adapters\/[^/]+\/adapter\.json$/.test(c.path)).map((c) => c.path.split('/')[1]))].sort();
}

/** One submission's part of the report, in Markdown. */
function section(name, manifest, adds, findings, binary) {
  const yesNo = (list, render) => (list.length === 0 ? ' none' : `\n${list.map((x) => `  - ${render(x)}`).join('\n')}`);
  const lines = [
    `### \`adapters/${name}\`: ${manifest.name} (\`${manifest.id}\` ${manifest.version})`,
    '',
    `- **Institutions:** ${adds.institutions.join(', ') || 'none'}`,
    `- **Hosts:**${yesNo(adds.hosts, (h) => `\`${h.host}\`${h.purpose ? `: ${h.purpose}` : ''}${h.new ? ' (**new**: no other adapter reaches it)' : ''}`)}`,
    `- **Writes:**${yesNo(adds.writes, (w) => `\`${w}\``)}`,
    `- **Needs trust:**${yesNo(adds.trust, (c) => `\`${c.capability}\` (${c.others} other adapters have it)`)}`,
    `- **Other capabilities:**${yesNo(adds.capabilities, (c) => `\`${c.capability}\` (${c.others} other adapters have it)`)}`,
    `- **Third parties:**${yesNo(adds.thirdParties, (t) => `\`${t}\``)}`,
    `- **Scans** (Il Conto's \`check_fixture\`, the token rule):${yesNo(findings, (f) => `\`${f.file}\`: ${f.rule}${f.fails ? ' (**fails**: its synthetic site)' : ' (for the reviewer: code)'}`)}`,
    ...(binary.length > 0 ? [`- **Not text** (not scanned, look at them):${yesNo(binary, (b) => `\`${b}\``)}`] : []),
    '',
  ];
  return lines.join('\n');
}

/**
 * The report on the submissions `names` (folders of `root`'s adapters/):
 * `{ text, failed }`, `failed` when a synthetic site's file has a finding.
 */
export async function report(names, { root = ROOT, aiReview = false } = {}) {
  const dir = path.join(root, 'adapters');
  const all = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  const manifests = Object.fromEntries(all.map((n) => [n, JSON.parse(fs.readFileSync(path.join(dir, n, 'adapter.json'), 'utf8'))]));
  const parts = ['## Submissions', ''];
  let failed = false;
  if (names.length === 0) parts.push('This pull request adds no adapter.', '');
  for (const name of names) {
    const { files, binary } = folderFiles(path.join(dir, name));
    const findings = await scan(files, shape(root));
    failed = failed || findings.some((f) => f.fails);
    parts.push(section(name, manifests[name], addsOf(manifests[name], all.filter((n) => n !== name).map((n) => manifests[n])), findings, binary));
  }
  parts.push(aiReview
    ? '**AI review:** asked for (the `ai-review` label); it runs on the project\'s own runner, or is skipped with a note there when the runner isn\'t set up.'
    : '**AI review:** not asked for. A maintainer starts it by labelling the pull request `ai-review` (it runs on the project\'s own runner with a local model, flags only, and never decides).', '');
  return { text: parts.join('\n'), failed };
}

/** `git diff --name-status base head`, as `{status, path}`. */
export function changes(base, head, root = ROOT) {
  const out = execFileSync('git', ['diff', '--name-status', '--no-renames', base, head], { cwd: root, encoding: 'utf8' });
  return out.split('\n').filter(Boolean).map((line) => {
    const [status, file] = line.split('\t');
    return { status: status[0], path: file };
  });
}

/** The command line (see the header). Answers the exit code. */
export async function main(argv, { root = ROOT, env = process.env, log = console.log, error = console.error, diff = changes } = {}) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { base: { type: 'string' }, head: { type: 'string' }, 'ai-review': { type: 'boolean' } } }));
  } catch (e) {
    error(e.message);
    return 2;
  }
  if (!values.base) {
    error('name the pull request\'s base: --base <commit>');
    return 2;
  }
  const names = addedFolders(diff(values.base, values.head || 'HEAD', root));
  const { text, failed } = await report(names, { root, aiReview: values['ai-review'] === true });
  log(text);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
  if (failed) error('a submitted synthetic site holds what looks like a real value or an unmarked token: see the report');
  return failed ? 1 : 0;
}

/* node:coverage ignore next 3 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
