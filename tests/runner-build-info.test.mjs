// The build line (runner/build-info.js, ADR-1002 decision 16) at the bottom
// of the popup, the side panel and an adapter's Details page: "Build
// <version>.<build> · <commit> · <date>" from the build's build-info.json, and what
// it says when there's none it can read.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { fakeDom, inBrowser, load, ROOT } from './helpers/runner.mjs';

const buildInfo = load('runner/build-info.js');
const INFO = { version: '1.0.0', build: 214, commit: '879fd3a-dirty', date: '2026-11-25 05:30 UTC', id: '0123456789abcdef' };
const api = { runtime: { getURL: (f) => `chrome-extension://ext/${f}` } };

/** fetch, faked: `answer` for the build's file, and what it was asked. */
function fakeFetch(answer) {
  const asked = [];
  const fetchFile = async (url) => {
    asked.push(url);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { asked, fetchFile };
}
const ok = (body) => ({ ok: true, json: async () => body });

test('the line: the version and build number, the commit and the date', () => {
  assert.equal(buildInfo.line(INFO), 'Build 1.0.0.214 · 879fd3a-dirty · 2026-11-25 05:30 UTC');
  for (const bad of [null, 'text', {}, { ...INFO, commit: '' }, { ...INFO, date: 3 }, { ...INFO, build: undefined }, { ...INFO, build: '214' }]) assert.equal(buildInfo.line(bad), globalThis.IlContoI18n.say('en', buildInfo.MISSING));
  assert.match(globalThis.IlContoI18n.say('en', buildInfo.MISSING), /scripts\/build\.sh/);
});

test('the stamp is read from the extension\'s own build-info.json; none if it can\'t be', async () => {
  const f = fakeFetch(ok(INFO));
  assert.deepEqual(await buildInfo.read(api, f.fetchFile), INFO);
  assert.deepEqual(f.asked, ['chrome-extension://ext/build-info.json']);
  assert.equal(buildInfo.FILE, 'build-info.json');
  assert.equal(await buildInfo.read(api, fakeFetch({ ok: false }).fetchFile), null);
  assert.equal(await buildInfo.read(api, fakeFetch(new TypeError('Failed to fetch')).fetchFile), null);
  assert.equal(await buildInfo.read(api, fakeFetch({ ok: true, json: async () => { throw new SyntaxError('bad'); } }).fetchFile), null);
});

test('it shows the line in #be-build', async () => {
  const { doc, byId } = fakeDom(['be-build']);
  assert.equal(await buildInfo.show(doc, api, fakeFetch(ok(INFO)).fetchFile), 'Build 1.0.0.214 · 879fd3a-dirty · 2026-11-25 05:30 UTC');
  assert.equal(byId('be-build').textContent, 'Build 1.0.0.214 · 879fd3a-dirty · 2026-11-25 05:30 UTC');
  await buildInfo.show(doc, api, fakeFetch({ ok: false }).fetchFile);
  assert.equal(byId('be-build').textContent, globalThis.IlContoI18n.say('en', buildInfo.MISSING));
});

test('in its page the file shows the build, through browser or chrome', async () => {
  for (const name of ['chrome', 'browser']) {
    const { doc, byId } = fakeDom(['be-build']);
    const f = fakeFetch(ok(INFO));
    const ctx = inBrowser(['runner/build-info.js'], { document: doc, [name]: api, fetch: f.fetchFile });
    assert.equal(await ctx.IlContoBuildInfo.ready, 'Build 1.0.0.214 · 879fd3a-dirty · 2026-11-25 05:30 UTC');
    assert.equal(byId('be-build').textContent, 'Build 1.0.0.214 · 879fd3a-dirty · 2026-11-25 05:30 UTC');
    assert.deepEqual(f.asked, ['chrome-extension://ext/build-info.json']);
  }
});

test('the developer pages end with the build line and load its script; Settings shows it under For developers; the popup and the panel no more', () => {
  const read = (page) => fs.readFileSync(path.join(ROOT, page), 'utf8');
  for (const page of ['runner/adapters.html', 'runner/catalogue.html', 'runner/publish.html', 'runner/build.html', 'runner/adapter-details.html']) {
    const html = read(page);
    // The last element of the body but the scripts, after the page's main.
    const body = html.slice(html.indexOf('</main>') + '</main>'.length, html.indexOf('</body>')).trim().split('\n').map((l) => l.trim()).filter(Boolean);
    assert.equal(body[0], '<footer class="be-build" id="be-build"></footer>', page);
    assert.ok(body.slice(1).every((l) => /^<script src="[^"]+"><\/script>$/.test(l)), page);
    assert.equal(body.at(-1), '<script src="build-info.js"></script>', page);
  }
  const settings = read('runner/settings.html');
  assert.ok(settings.indexOf('id="be-build"') > settings.indexOf('id="developers"'), "Settings' For developers");
  assert.match(settings, /<script src="build-info\.js"><\/script>\n<\/body>/);
  for (const page of ['runner/popup.html', 'sidepanel/panel.html']) assert.doesNotMatch(read(page), /be-build"|build-info\.js/, page);
  assert.match(read('sidepanel/panel.css'), /\.be-build \{[^}]*font-size: 11px;[^}]*color: var\(--faint\)/, 'a grey of 4.5:1 at least on the ground');
  assert.match(read('runner/settings.css'), /\.be-settings-build \{[^}]*color: var\(--faint\)/);
});
