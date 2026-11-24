// Il Conto extension: its name, icon and licence, both builds, and a tree
// without private data.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const read = (p, root = ROOT) => fs.readFileSync(path.join(root, p), 'utf8');
const NAME = 'Il Conto';
const SUBTITLE = 'Il Conto browser extension: export your banks, investments and receipts to Il Conto';
const PAGES = 'Il Conto extension';

// Width and height of a PNG, from its IHDR chunk.
function pngSize(file) {
  const b = fs.readFileSync(file);
  assert.equal(b.subarray(1, 4).toString('latin1'), 'PNG', `${file} is not a PNG`);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

// Every file a manifest points at, relative to its folder, with the content
// scripts the background registers (content/scripts.json, ADR-1002).
function referenced(m, root) {
  const files = new Set(Object.values(m.icons));
  files.add('content/scripts.json');
  for (const c of JSON.parse(read('content/scripts.json', root)).scripts) for (const js of c.js) files.add(js);
  for (const w of m.web_accessible_resources) {
    // A pattern (runner/adapters/*.page.js) names files a build may not have.
    for (const r of (typeof w === 'string' ? [w] : w.resources)) if (!r.includes('*')) files.add(r);
  }
  for (const s of m.background.scripts || [m.background.service_worker]) files.add(s);
  const panel = m.side_panel?.default_path || m.sidebar_action?.default_panel;
  files.add(panel);
  if (m.sidebar_action) files.add(m.sidebar_action.default_icon);
  if (m.user_scripts) files.add(m.user_scripts.api_script);
  files.add((m.action || m.browser_action).default_popup);
  return [...files];
}

// The tracked files (git), or the working tree without git-ignored folders
// when this is a copy without .git (the remote build hosts).
function treeFiles() {
  try {
    return execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n').filter(Boolean);
  } catch {
    const skip = new Set(['.git', 'node_modules', 'dist', '.playwright-mcp', '.superpowers']);
    const out = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name);
        if (e.isDirectory()) { if (!skip.has(e.name)) walk(rel); } else out.push(rel);
      }
    };
    walk('');
    return out;
  }
}

// Both builds, made once into a temporary folder (never dist/).
let built, out;
after(() => out && fs.rmSync(out, { recursive: true, force: true }));
function builds() {
  if (built) return built;
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-extension-build-'));
  execFileSync('bash', [path.join(ROOT, 'scripts/build.sh')], { env: { ...process.env, OUT: out }, stdio: 'ignore' });
  built = { firefox: path.join(out, 'firefox'), chrome: path.join(out, 'chrome') };
  return built;
}

for (const [file, target, version] of [['manifest.json', 'firefox', 2], ['manifest-chrome.json', 'chrome', 3]]) {
  test(`${file} is Il Conto's, with the subtitle and the page titles`, () => {
    const m = JSON.parse(read(file));
    assert.equal(m.manifest_version, version);
    assert.equal(m.name, NAME);
    assert.equal(m.description, SUBTITLE);
    assert.ok(m.description.length <= 132, 'stores cut descriptions at 132 characters');
    assert.equal((m.browser_action || m.action).default_title, PAGES);
    if (m.sidebar_action) assert.equal(m.sidebar_action.default_title, PAGES);
  });

  test(`the ${target} build has its manifest and every file it names`, () => {
    const dir = builds()[target];
    assert.deepEqual(JSON.parse(read('manifest.json', dir)), JSON.parse(read(file)));
    for (const f of referenced(JSON.parse(read(file)), dir)) assert.ok(fs.existsSync(path.join(dir, f)), `${target}: ${f}`);
    assert.ok(fs.existsSync(path.join(dir, 'LICENSE')), `${target}: LICENSE`);
    assert.ok(fs.existsSync(path.join(dir, 'lib/LICENSE-pdf.js.txt')), `${target}: pdf.js licence`);
    for (const [size, f] of Object.entries(JSON.parse(read(file)).icons)) {
      assert.deepEqual(pngSize(path.join(dir, f)), [Number(size), Number(size)], f);
    }
  });
}

test('the panel shows the name, with Il Conto\'s icon', () => {
  const html = read('sidepanel/panel.html');
  assert.match(html, /<title>Il Conto extension<\/title>/);
  assert.match(html, /<h2 id="be-title"[^>]*>Il Conto extension<\/h2>/);
  assert.match(read('sidepanel/panel.js'), /els\.title\.textContent = 'Il Conto extension'/);
  assert.match(read('sidepanel/panel.css'), /\.be-logo \{[^}]*url\(\.\.\/icons\/icon\.svg\)/);
  const svg = read('icons/icon.svg');
  assert.match(svg, /fill="#00796b"/, 'Il Conto\'s teal');
});

test('licensed AGPL-3.0-or-later, pdf.js keeping its Apache-2.0 notice', () => {
  assert.match(read('LICENSE'), /GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3, 19 November 2007/);
  assert.equal(JSON.parse(read('package.json')).license, 'AGPL-3.0-or-later');
  assert.match(read('lib/LICENSE-pdf.js.txt'), /Apache License\s+Version 2\.0, January 2004/);
  for (const f of ['lib/pdf.min.js', 'lib/pdf.worker.min.js']) {
    assert.match(read(f), /Copyright 2023 Mozilla Foundation[\s\S]*Licensed under the Apache License, Version 2\.0/, f);
  }
  // Il Conto's pinned files keep their own licences (vendor/ilconto: the
  // runtime is MIT OR Apache-2.0) or none (tests/fixtures/ilconto: its
  // synthetic pages); scripts/check-pin.mjs holds them to Il Conto's commit.
  const pinned = (f) => f.startsWith('vendor/') || f.startsWith('tests/fixtures/ilconto/');
  const sources = treeFiles().filter((f) => /\.(js|mjs|css|html|sh)$/.test(f) && !f.startsWith('lib/') && !pinned(f));
  assert.ok(sources.length > 50);
  for (const f of sources) assert.match(read(f), /SPDX-License-Identifier: AGPL-3\.0-or-later/, f);
  for (const f of treeFiles().filter((f) => f.startsWith('vendor/') && f.endsWith('.js'))) {
    assert.match(read(f), /^\/\/ SPDX-License-Identifier: /, f);
  }
});

test('the tree holds no private data: no capture folders, no statement or export files', () => {
  const files = treeFiles();
  assert.ok(files.includes('manifest.json'));
  // Allowed data files: the manifests and lock, the content scripts' list,
  // the icons, adapters' manifests, a bundled adapter's harness setup,
  // expectation and synthetic pages (each page one its site serves and
  // small, tests/adapters-*.test.mjs), and Il Conto's synthetic fixtures,
  // pinned file by file to its commit (vendor/ilconto/PIN.json, scripts/check-pin.mjs).
  const allowed = (f) => ['manifest.json', 'manifest-chrome.json', 'package.json', 'package-lock.json',
    'lib/LICENSE-pdf.js.txt', 'icons/icon16.png', 'icons/icon48.png', 'icons/icon128.png',
    'vendor/ilconto/PIN.json', 'content/scripts.json'].includes(f)
    || /^(adapters|tests\/browser\/adapters)\/[^/]+\/adapter\.json$/.test(f)
    || /^adapters\/[^/]+\/(harness|expected)\.json$/.test(f) || /^adapters\/[^/]+\/pages\//.test(f)
    || /^adapters\/[^/]+\/fixtures\//.test(f)
    || f.startsWith('tests/fixtures/ilconto/');
  const forbidden = files.filter((f) =>
    /(^|\/)(\.playwright-mcp|\.superpowers|dist|node_modules)\//.test(f)
    || /\.(har|csv|ofx|qfx|qif|pdf|xlsx?|png|jpe?g|json|txt|log|zip)$/i.test(f) && !allowed(f));
  assert.deepEqual(forbidden, []);
});

test("Il Conto's pinned files are as PIN.json pins them", async () => {
  const { problems } = await import('../scripts/check-pin.mjs');
  assert.deepEqual(problems(ROOT), []);
});

test('the coverage gate holds every runner script, its scripts and the bundled adapters, each loaded by a test', () => {
  // A file no test loads isn't in the coverage report at all: each is named by one.
  const gate = JSON.parse(read('package.json')).scripts.coverage;
  assert.match(gate, /--test-coverage-include="runner\/\*\.js" --test-coverage-include="scripts\/\*\.mjs" --test-coverage-include="adapters\/\*\/adapter\.js" --test-coverage-lines=100/);
  // Each bundled adapter is run by one harness's tests (tests/helpers/bundled.mjs), its whole-adapter
  // suite beside its own cases.
  const tests = treeFiles().filter((f) => /^tests\/[^/]+\.test\.mjs$/.test(f)).map((f) => read(f)).join('\n');
  for (const f of treeFiles().filter((f) => /^runner\/[^/]+\.js$/.test(f) || /^scripts\/[^/]+\.mjs$/.test(f))) {
    const named = f.startsWith('runner/') ? `'${f}'` : `../${f}'`;
    assert.ok(tests.includes(named) || tests.includes(`'${f}'`), `${f} is loaded by no test`);
  }
  // Every bundled adapter runs in tests/adapters.test.mjs (each folder of adapters/), with its own tests.
  for (const dir of new Set(treeFiles().filter((f) => /^adapters\/[^/]+\/adapter\.js$/.test(f)).map((f) => f.split('/')[1]))) {
    assert.ok(tests.includes(`'${dir}'`), `adapters/${dir} has no tests of its own`);
  }
});
