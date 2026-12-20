// Il Conto extension: its name, icon and licence, both builds, and a tree
// without private data.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { ALL, STREAMS } from './helpers/bundled.mjs';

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

// Every file a manifest points at, relative to its folder.
function referenced(m) {
  const files = new Set(Object.values(m.icons));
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

test("the repository's root has no manifest, so no browser loads it as an extension: the builds have theirs", () => {
  // A browser loading the root would run unbuilt code (no bundled adapters, no
  // libraries, no build line): dist/chrome and dist/firefox are the extension.
  assert.ok(!fs.existsSync(path.join(ROOT, 'manifest.json')), 'manifest.json at the root');
  assert.deepEqual(treeFiles().filter((f) => /(^|\/)manifest[^/]*\.json$/.test(f) && !f.startsWith('tests/fixtures/')), []);
  assert.deepEqual(fs.readdirSync(path.join(ROOT, 'manifests')).sort(), ['chrome.json', 'firefox.json']);
  assert.match(read('README.md'), /^# Il Conto\n\nLoad dist\/chrome or dist\/firefox, never this folder; build with npm ci && scripts\/build\.sh\.\n/);
  const build = read('scripts/build.sh');
  assert.match(build, /^build firefox manifests\/firefox\.json$/m);
  assert.match(build, /^build chrome manifests\/chrome\.json$/m);
  assert.match(build, /^node scripts\/build-info\.mjs "\$OUT" firefox chrome$/m);
});

for (const [file, target, version] of [['manifests/firefox.json', 'firefox', 2], ['manifests/chrome.json', 'chrome', 3]]) {
  test(`${file} is Il Conto's, with the subtitle and the page titles`, () => {
    const m = JSON.parse(read(file));
    assert.equal(m.manifest_version, version);
    assert.equal(m.name, NAME);
    // Its words from the word tables (`__MSG_<key>__`, English the default, ADR-1096).
    assert.equal(m.default_locale, 'en');
    const en = JSON.parse(read('_locales/en/messages.json'));
    const msg = (v) => {
      const key = /^__MSG_([A-Za-z0-9_]+)__$/.exec(v);
      assert.ok(key && en[key[1]], `${v} is a word of the English table`);
      return en[key[1]].message;
    };
    assert.equal(msg(m.description), SUBTITLE);
    for (const lang of fs.readdirSync(path.join(ROOT, '_locales'))) {
      const table = JSON.parse(read(`_locales/${lang}/messages.json`));
      assert.ok((table.ext_description || en.ext_description).message.length <= 132, `stores cut descriptions at 132 characters (${lang})`);
    }
    assert.equal(msg((m.browser_action || m.action).default_title), PAGES);
    if (m.sidebar_action) assert.equal(msg(m.sidebar_action.default_title), PAGES);
  });

  test(`${file} grants exactly the bundled adapters' hosts, so none of them runs without its permission`, () => {
    // A run refuses as permission_missing a host the build isn't granted (runner/runs.js):
    // Amazon's six stores came without theirs, and every run of them failed so.
    const m = JSON.parse(read(file));
    const granted = (version === 3 ? m.host_permissions : m.permissions.filter((p) => p.includes('://')))
      .map((p) => /^https:\/\/([^/*]+)\/\*$/.exec(p)?.[1] || p).sort();
    const hosts = new Set();
    for (const id of ALL) for (const h of JSON.parse(read(`adapters/${id}/adapter.json`)).hosts) hosts.add(typeof h === 'string' ? h : h.host);
    assert.deepEqual(granted, [...hosts].sort());
  });

  test(`the ${target} build has its manifest and every file it names`, () => {
    const dir = builds()[target];
    // Its manifest, its version <version>.<build> (Chrome's with the build's stamp as version_name), and the stamp (scripts/build-info.mjs).
    const info = JSON.parse(read('build-info.json', dir));
    assert.deepEqual(Object.keys(info), ['version', 'build', 'commit', 'date', 'id']);
    assert.equal(info.version, JSON.parse(read('package.json')).version);
    assert.equal(info.version, JSON.parse(read(file)).version, 'the manifest has the package\'s version');
    assert.ok(Number.isSafeInteger(info.build) && info.build >= 0 && info.build <= 65535, 'a version part Chrome takes');
    assert.match(info.id, /^[0-9a-f]{16}$/);
    const want = JSON.parse(read(file));
    want.version = `${info.version}.${info.build}`;
    if (target === 'chrome') want.version_name = `${want.version} ${info.commit} ${info.date}`;
    assert.deepEqual(JSON.parse(read('manifest.json', dir)), want);
    // The background's entry carries the build's id (its worker loads its scripts with it).
    assert.match(read('background/background.js', dir), new RegExp(`^globalThis\\.IlContoBuild = '${info.id}';$`, 'm'));
    // The pages that show the build line load its script: Settings' For developers, and the developer pages at
    // their foot (the redesign of 2026-12-19, step 5); the popup and the side panel no more.
    for (const page of ['runner/adapters.html', 'runner/catalogue.html', 'runner/publish.html', 'runner/build.html', 'runner/adapter-details.html']) {
      const html = read(page, dir);
      assert.match(html, /<footer class="be-build" id="be-build"><\/footer>\n\s*<script/, page);
      assert.match(html, /<script src="build-info\.js"><\/script>\n<\/body>/, page);
    }
    assert.match(read('runner/settings.html', dir), /<section class="be-panel be-section" id="developers"[\s\S]*<p class="be-note be-settings-build" id="be-build"><\/p>\n\s*<\/section>/);
    assert.match(read('runner/settings.html', dir), /<script src="build-info\.js"><\/script>\n<\/body>/);
    for (const page of ['runner/popup.html', 'sidepanel/panel.html']) {
      assert.doesNotMatch(read(page, dir), /id="be-build"|build-info\.js/, page);
    }
    for (const f of referenced(JSON.parse(read(file)))) assert.ok(fs.existsSync(path.join(dir, f)), `${target}: ${f}`);
    assert.ok(fs.existsSync(path.join(dir, 'LICENSE')), `${target}: LICENSE`);
    assert.ok(fs.existsSync(path.join(dir, 'lib/LICENSE-pdf.js.txt')), `${target}: pdf.js licence`);
    // Every adapter of adapters/ is bundled, wrapped (scripts/build-adapters.mjs).
    const bundled = JSON.parse(read('runner/adapters/bundled.json', dir)).adapters;
    const own = treeFiles().filter((f) => /^adapters\/[^/]+\/adapter\.json$/.test(f)).map((f) => JSON.parse(read(f)).id);
    assert.ok(own.length >= 2);
    for (const id of own) {
      assert.ok(fs.existsSync(path.join(dir, bundled[id].file)), `${target}: ${id}`);
      assert.match(read(bundled[id].file, dir), /^\/\/ SPDX-License-Identifier: AGPL-3\.0-or-later\n\/\/ GENERATED by scripts\/build-adapters\.mjs from adapters\//);
    }
    for (const [size, f] of Object.entries(JSON.parse(read(file)).icons)) {
      assert.deepEqual(pngSize(path.join(dir, f)), [Number(size), Number(size)], f);
    }
  });
}

test('the panel shows the name, with Il Conto\'s icon', () => {
  const html = read('sidepanel/panel.html');
  // Its title, the extension's name from the word tables (ADR-1096), and its one level-one heading, the
  // short name that fits at 320 px, the connection beside it (the usability review of 2026-12-17, S29).
  assert.match(html, /<title data-i18n="ext_title"><\/title>/);
  assert.match(html, /<h1 id="be-title" data-i18n="panel_title"><\/h1>/, "the page's one level-one heading");
  assert.equal(JSON.parse(read('_locales/en/messages.json')).ext_title.message, 'Il Conto extension');
  assert.equal(JSON.parse(read('_locales/en/messages.json')).panel_title.message, 'Il Conto');
  // By source (the redesign of 2026-12-19): the header (the connection, the panel in a tab, Settings, the
  // theme), the home (its status region, getting started, the sources one line each, Export all and where
  // it goes), then a source's screen (now with the tab's pause, its last run, its history: this tab's
  // sites, its network, its earlier runs; Manage in Settings).
  const at = (id) => html.indexOf(`id="${id}"`);
  const order = ['be-title', 'be-ic-chip', 'be-panel-tab', 'be-settings', 'be-theme', 'be-stale', 'be-home', 'be-home-status', 'be-setup', 'be-home-list', 'be-export-all', 'be-home-add', 'be-ex-goes', 'be-ex-change',
    'be-source', 'be-back', 'be-screen-name', 'be-screen-status', 'be-now', 'be-pause-host', 'be-result', 'be-history', 'be-browsing-host', 'be-history-network', 'be-past', 'be-screen-manage'];
  assert.ok(order.every((id) => at(id) > 0), 'each part there');
  assert.deepEqual([...order].sort((a, b) => at(a) - at(b)), order);
  // Export all (runner/export-page.js, ADR-1041); where it sends, connecting, adding and the rows are Settings' (step 5).
  for (const id of ['be-src-list', 'be-results', 'be-pinned', 'be-views', 'be-to-ilconto', 'be-to-files', 'be-ic-url', 'be-add', 'be-ex-status', 'be-build']) {
    assert.doesNotMatch(html, new RegExp(`id="${id}"`), id);
  }
  // One status region on the home, one on a source's screen.
  const home = html.slice(at('be-home'), at('be-source'));
  assert.deepEqual([...home.matchAll(/id="([^"]+)"[^>]*role="status"/g)].map((m) => m[1]), ['be-home-status']);
  const screen = html.slice(at('be-source'), html.indexOf('</main>'));
  assert.equal((screen.match(/role="status"/g) || []).length, 1);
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
  assert.ok(files.includes('manifests/firefox.json'));
  // Allowed data files: the manifests and lock, the icons, adapters' manifests, a bundled adapter's harness setup,
  // expectation and synthetic pages (each page one its site serves and
  // small, tests/adapters-*.test.mjs), the catalogue's empty synthetic index
  // signed by Il Conto's minisign crate (its content checked below), the
  // catalogue's descriptions and changes of the bundled adapters (words only,
  // one entry per adapter: scripts/build-catalogue.mjs, ADR-1016), and Il
  // Conto's synthetic fixtures, pinned file by file to its commit
  // (vendor/ilconto/PIN.json, scripts/check-pin.mjs); and the extension's
  // word tables and their lists of drafts (words and keys only,
  // `_locales/<lang>/messages.json` and `_unreviewed.json`, ADR-1096); and
  // where "Submit to Il Conto" sends (configuration only, ADR-1183, below);
  // and an adapter's extension-only settings (`extension.json`, ADR-1002 decision 32).
  const allowed = (f) => ['manifests/firefox.json', 'manifests/chrome.json', 'package.json', 'package-lock.json',
    'lib/LICENSE-pdf.js.txt', 'icons/icon16.png', 'icons/icon48.png', 'icons/icon128.png',
    'vendor/ilconto/PIN.json', 'tests/fixtures/catalogue/rsign/index.json',
    'catalogue/adapters.json', 'catalogue/submit.json'].includes(f)
    || /^(adapters|tests\/browser\/adapters)\/[^/]+\/(adapter|extension)\.json$/.test(f)
    || /^adapters\/[^/]+\/(harness|expected)\.json$/.test(f) || /^adapters\/[^/]+\/pages\//.test(f)
    || f.startsWith('tests/fixtures/ilconto/')
    || /^_locales\/[A-Za-z_]+\/(messages|_unreviewed)\.json$/.test(f);
  const forbidden = files.filter((f) =>
    /(^|\/)(\.playwright-mcp|\.superpowers|dist|node_modules)\//.test(f)
    || /\.(har|csv|ofx|qfx|qif|pdf|xlsx?|png|jpe?g|json|txt|log|zip)$/i.test(f) && !allowed(f));
  assert.deepEqual(forbidden, []);
  assert.equal(read('tests/fixtures/catalogue/rsign/index.json'), '{"schema_version":1,"packs":[]}\n');
  // Submit's target: addresses and a public key only, open since the repository went public (ADR-1183 decision 1).
  const submit = JSON.parse(read('catalogue/submit.json'));
  assert.deepEqual(Object.keys(submit).sort(), ['//', 'catalogue', 'forge', 'open', 'repository', 'send_to']);
  assert.deepEqual({ ...submit, '//': undefined }, {
    '//': undefined, open: true, forge: 'github', repository: 'https://github.com/porelli/ilconto-extension',
    catalogue: { address: 'https://porelli.github.io/ilconto-extension/', key: 'RWSbjDAwCVXB9DGb5pVpILai+WQCp4OGlq/HNK2qumRNC4fM2vtGplqV' },
    send_to: 'https://github.com/porelli/ilconto-extension/issues/new',
  });
});

// The made-up membership number (a repeating pattern) and approval and
// authorization codes of the synthetic Costco pages.
const MADE_UP = ['111122223333', 'APPR99', 'AUTH77'];

test("X-4's adapters' pages are synthetic sites: every file served by a route, or a changed one", () => {
  // The other streams' suites check their own pages (tests/adapters-<stream>.test.mjs).
  const sites = STREAMS.x4.map((name) => `adapters/${name}/pages`);
  const files = treeFiles().filter((f) => sites.some((dir) => f.startsWith(`${dir}/`)));
  assert.ok(sites.length >= 2);
  for (const dir of sites) {
    const site = JSON.parse(read(`${dir}/site.json`));
    assert.match(site['//'], /^Synthetic: /, `${dir}/site.json says it is synthetic`);
    const canaries = JSON.parse(read(`${dir}/canaries.json`));
    // Marked synthetic, or one of the few made-up numbers and codes a page's
    // field can't hold a marker in: never any number or code.
    for (const secret of canaries.secrets) {
      assert.ok(/SYNTHETIC|synthetic/.test(secret) || MADE_UP.includes(secret), `${dir}: a made-up secret`);
    }
    const served = new Set([site.not_found, ...site.routes.map((r) => r.file)]);
    for (const f of files.filter((g) => g.startsWith(`${dir}/`)).map((g) => g.slice(dir.length + 1))) {
      const changed = /^changed\/(.+)\.[^.]+\.([^.]+)$/.exec(f);
      assert.ok(['site.json', 'canaries.json'].includes(f) || served.has(f) || (changed && served.has(`${changed[1]}.${changed[2]}`)), `${dir}/${f} is served by no route`);
    }
  }
});

test("Il Conto's pinned files are as PIN.json pins them", async () => {
  const { problems } = await import('../scripts/check-pin.mjs');
  assert.deepEqual(problems(ROOT), []);
});

test('the coverage gate holds every runner script, its scripts and the bundled adapters, each loaded by a test', () => {
  // A file no test loads isn't in the coverage report at all: each is named by one.
  const gate = JSON.parse(read('package.json')).scripts.coverage;
  assert.match(gate, /--test-coverage-include="runner\/\*\.js" --test-coverage-include="scripts\/\*\.mjs" --test-coverage-include="adapters\/\*\/adapter\.js" --test-coverage-include="adapters\/\*\/statements\.js" --test-coverage-lines=100/);
  const tests = treeFiles().filter((f) => /^tests\/[^/]+\.test\.mjs$/.test(f)).map((f) => read(f)).join('\n');
  for (const f of treeFiles().filter((f) => /^runner\/[^/]+\.js$/.test(f) || /^scripts\/[^/]+\.mjs$/.test(f))) {
    const named = f.startsWith('runner/') ? `'${f}'` : `../${f}'`;
    assert.ok(tests.includes(named) || tests.includes(`'${f}'`), `${f} is loaded by no test`);
  }
});

test('every bundled adapter is one stream\'s, run by its harness, in the one layout', () => {
  // tests/helpers/bundled.mjs names each folder of adapters/ once, so each
  // runs in its stream's whole-adapter suite and browser suite.
  const folders = [...new Set(treeFiles().filter((f) => f.startsWith('adapters/')).map((f) => f.split('/')[1]))].sort();
  assert.deepEqual(ALL, folders);
  assert.equal(new Set(ALL).size, ALL.length, 'no adapter is two streams\'');
  for (const stream of ['x3a', 'x3b', 'x3c']) {
    assert.match(read(`tests/adapters-${stream}.test.mjs`), new RegExp(`from './helpers/harness-${stream}\\.mjs'`));
    assert.match(read(`tests/browser/bundled-${stream}.e2e.mjs`), new RegExp(`STREAMS\\.${stream}\\b`));
  }
  // The submitted ones (every folder no stream lists, ADR-1183) in the submissions' suites.
  assert.match(read('tests/adapters-submitted.test.mjs'), /from '\.\/helpers\/harness-submitted\.mjs'/);
  assert.match(read('tests/browser/bundled-submitted.e2e.mjs'), /STREAMS\.submitted\b/);
  // X-4's adapters have their whole-adapter cases in their own tests.
  for (const name of STREAMS.x4) assert.match(read(`tests/adapter-${name}.test.mjs`), new RegExp(`adapter\\('${name}'\\)`));
  assert.match(read('tests/browser/stores.e2e.mjs'), /STREAMS\.x4/);
  // One layout: the manifest and code the build takes, and the tests' setup,
  // expectation and synthetic pages beside them (ADR-1003); BMO's and CTFS's
  // statement parsers beside their adapter.js, which holds a copy of each;
  // and an adapter's extension-only settings, when it has some.
  const modules = { bmo: ['statements.js'], ctfs: ['statements.js'] };
  for (const name of ALL) {
    const own = [...new Set(treeFiles().filter((f) => f.startsWith(`adapters/${name}/`)).map((f) => f.split('/')[2]))].sort();
    const extra = own.includes('extension.json') ? ['extension.json'] : [];
    assert.deepEqual(own, ['adapter.js', 'adapter.json', 'expected.json', 'harness.json', 'pages', ...extra, ...(modules[name] || [])].sort(), `adapters/${name}`);
    assert.equal(JSON.parse(read(`adapters/${name}/adapter.json`)).id, `ilconto.${name}`);
  }
});

test("both builds carry Submit's target as configured, and not the catalogue's entries", () => {
  for (const dir of Object.values(builds())) {
    assert.equal(fs.readFileSync(path.join(dir, 'catalogue', 'submit.json'), 'utf8'), read('catalogue/submit.json'));
    assert.deepEqual(fs.readdirSync(path.join(dir, 'catalogue')), ['submit.json']);
  }
});
