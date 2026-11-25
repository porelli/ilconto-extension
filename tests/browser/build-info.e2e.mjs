// SPDX-License-Identifier: AGPL-3.0-or-later
// Which code the browser runs, in both browsers (ADR-1002, decision 16; the
// user's request of 2026-11-25): the built extension's popup, side panel and
// an adapter's Details page each end with its build line, from the
// build-info.json scripts/build.sh wrote, and Chrome's manifest has it as
// `version_name`; and the repository's root, which has no manifest, is no
// extension a browser loads (it would run unbuilt code).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { loadError } from './browsers.mjs';
import { ROOT } from './extension.mjs';
import { BROWSERS, suite } from './harness.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const LINE = /^Build \d+\.\d+\.\d+ · ([0-9a-f]{7,}(-dirty)?|unknown) · \d{4}-\d\d-\d\d \d\d:\d\d UTC$/;
const PAGES = ['runner/popup.html', 'sidepanel/panel.html', 'runner/adapter-details.html?id=example.example-bank'];
/** Each browser's own words for a folder without a manifest. */
const NO_MANIFEST = { chromium: /Manifest file is missing or unreadable/, firefox: /does not contain a valid manifest/ };

for (const name of BROWSERS) {
  describe(`the build line in ${name}`, { concurrency: false }, () => {
    let world, info;
    before(async () => {
      world = await suite(name);
      const dir = name === 'chromium' ? world.built.chrome : world.built.firefox;
      info = JSON.parse(fs.readFileSync(path.join(dir, 'build-info.json'), 'utf8'));
    });
    after(() => world.close());

    for (const file of PAGES) {
      test(`${file.split('?')[0]} ends with the build's line`, async () => {
        const page = await world.browser.page(file);
        try {
          let text = '';
          for (let i = 0; i < 100 && !text; i += 1) {
            text = await world.browser.evaluate(page, "(document.getElementById('be-build') || { textContent: '' }).textContent").catch(() => '');
            if (!text) await wait(100);
          }
          assert.equal(text, `Build ${info.version} · ${info.commit} · ${info.date}`);
          assert.match(text, LINE);
          // At the bottom of the page: the last element of its body before the scripts.
          assert.equal(await world.browser.evaluate(page, "[...document.body.children].filter((e) => e.tagName !== 'SCRIPT').at(-1).id"), 'be-build');
          if (name === 'chromium') {
            assert.equal(await world.browser.evaluate(page, 'chrome.runtime.getManifest().version_name'), `${info.version} ${info.commit} ${info.date}`);
          }
        } finally {
          await world.browser.closeTab(page);
        }
      });
    }
  });

  test(`${name} won't load the repository's root as an extension: it has no manifest`, async () => {
    assert.match(String(await loadError(name, ROOT)), NO_MANIFEST[name]);
  });
}
