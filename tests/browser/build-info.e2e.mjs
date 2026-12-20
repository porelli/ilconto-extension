// SPDX-License-Identifier: AGPL-3.0-or-later
// Which code the browser runs, in both browsers (ADR-1002, decision 16; the
// user's request of 2026-11-25): the developer pages (the site scripts, an
// adapter's Details, the catalogue's entries, publishing) each end with its
// build line, and Settings says it under For developers (the redesign of
// 2026-12-19, step 5: the popup and the side panel no longer do), from the
// build-info.json scripts/build.sh wrote, and Chrome's manifest has it as
// `version_name`; and the repository's root, which has no manifest, is no
// extension a browser loads (it would run unbuilt code). Each build's
// manifest version is <version>.<build>, its background runs the build's id,
// and Settings and the popup say "Reload the extension" when the background runs
// another build than the page: in Chromium, a build rebuilt at the same path
// while the old worker runs, which the button then reloads into the new
// build's scripts, never one build's imports with another's (ADR-1002,
// amendment of 2026-11-29).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { loadError } from './browsers.mjs';
import { ROOT } from './extension.mjs';
import { BROWSERS, settled, suite } from './harness.mjs';
const LINE = /^Build \d+\.\d+\.\d+\.\d+ · ([0-9a-f]{7,}(-dirty)?|unknown) · \d{4}-\d\d-\d\d \d\d:\d\d UTC$/;
/** The pages that end with the build's line (the developer pages); Settings says it in its For developers; the popup and the side panel don't. */
const PAGES = ['runner/adapters.html', 'runner/adapter-details.html?id=example.example-bank', 'runner/catalogue.html', 'runner/publish.html'];
const NONE = ['runner/popup.html', 'sidepanel/panel.html'];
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

    test("Settings says the build's line under For developers", async () => {
      const page = await world.browser.page('runner/settings.html#developers');
      try {
        const text = await settled(() => world.browser.evaluate(page, "(document.getElementById('be-build') || { textContent: '' }).textContent").catch(() => ''));
        assert.equal(text, `Build ${info.version}.${info.build} · ${info.commit} · ${info.date}`);
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-build').closest('section').id"), 'developers');
      } finally {
        await world.browser.closeTab(page);
      }
    });

    for (const file of NONE) {
      test(`${file} has no build line`, async () => {
        const page = await world.browser.page(file);
        try {
          assert.equal(await settled(() => world.browser.evaluate(page, "document.readyState === 'complete'")), true);
          assert.equal(await world.browser.evaluate(page, "document.getElementById('be-build')"), null);
        } finally {
          await world.browser.closeTab(page);
        }
      });
    }

    for (const file of PAGES) {
      test(`${file.split('?')[0]} ends with the build's line`, async () => {
        const page = await world.browser.page(file);
        try {
          const text = await settled(() => world.browser.evaluate(page, "(document.getElementById('be-build') || { textContent: '' }).textContent").catch(() => ''));
          assert.equal(text, `Build ${info.version}.${info.build} · ${info.commit} · ${info.date}`);
          assert.match(text, LINE);
          // At the bottom of the page: the last element of its body before the scripts.
          assert.equal(await world.browser.evaluate(page, "[...document.body.children].filter((e) => e.tagName !== 'SCRIPT').at(-1).id"), 'be-build');
          if (name === 'chromium') {
            assert.equal(await world.browser.evaluate(page, 'chrome.runtime.getManifest().version_name'), `${info.version}.${info.build} ${info.commit} ${info.date}`);
          }
          const api = name === 'chromium' ? 'chrome' : 'browser';
          assert.equal(await world.browser.evaluate(page, `${api}.runtime.getManifest().version`), `${info.version}.${info.build}`);
        } finally {
          await world.browser.closeTab(page);
        }
      });
    }
  });

  describe(`the background's build in ${name}`, { concurrency: false }, () => {
    let world, dir;
    before(async () => {
      world = await suite(name);
      dir = name === 'chromium' ? world.built.chrome : world.built.firefox;
    });
    after(() => world.close());
    const api = name === 'chromium' ? 'chrome' : 'browser';
    const idOf = () => JSON.parse(fs.readFileSync(path.join(dir, 'build-info.json'), 'utf8')).id;
    /** Settings (or `file`, the popup): what the background says it runs, and whether the page asks to reload the extension. */
    async function sources(file = 'runner/settings.html') {
      const page = await world.browser.page(file);
      const seen = await settled(() => world.browser.evaluate(page, `(async () => {
          if (!document.getElementById('be-stale-reload').textContent) return null;
          const answer = await ${api}.runtime.sendMessage({ action: 'build-id' });
          const stale = document.getElementById('be-stale');
          return JSON.stringify({ id: answer && answer.value, stale: !stale.hidden, text: stale.textContent.trim().replace(/\\s+/g, ' ') });
        })()`).catch(() => null));
      return { page, ...JSON.parse(seen) };
    }

    test('the background runs the build the page is: nothing to reload', async () => {
      const { page, id, stale } = await sources();
      try {
        assert.match(idOf(), /^[0-9a-f]{16}$/);
        assert.deepEqual([id, stale], [idOf(), false]);
      } finally {
        await world.browser.closeTab(page);
      }
      // Nor in the popup.
      const popup = await sources('runner/popup.html');
      try {
        assert.deepEqual([popup.id, popup.stale], [idOf(), false]);
      } finally {
        await world.browser.closeTab(popup.page);
      }
    });

    test('rebuilt at the same path while the old background runs: "Reload the extension"; the button reloads it into the new build', async () => {
      // The rebuild, as scripts/build.sh writes one: a new id in the stamp and the entry, and a
      // runner script of its own (runner/background.js, imported by the entry as runner/runs.js is)
      // that answers with its mark, so the id shows it.
      const old = idOf();
      const rebuilt = 'rebuilt000000000b';
      const entry = path.join(dir, 'background', 'background.js');
      fs.writeFileSync(entry, fs.readFileSync(entry, 'utf8').replace(`globalThis.IlContoBuild = '${old}';`, `globalThis.IlContoBuild = '${rebuilt}';`));
      const runner = path.join(dir, 'runner', 'background.js');
      const code = fs.readFileSync(runner, 'utf8');
      const answers = "(typeof root.IlContoBuild === 'string' ? root.IlContoBuild : null)";
      assert.ok(code.includes(answers));
      fs.writeFileSync(runner, code.replace(answers, "(typeof root.IlContoBuild === 'string' ? `${root.IlContoBuild}-runs` : null)"));
      const info = path.join(dir, 'build-info.json');
      fs.writeFileSync(info, JSON.stringify({ ...JSON.parse(fs.readFileSync(info, 'utf8')), id: `${rebuilt}-runs` }));
      // The popup, the first thing a person opens, says it too, first (finding #15 of 2026-11-29).
      const popup = await sources('runner/popup.html');
      try {
        assert.deepEqual([popup.id, popup.stale], [old, true], 'the popup says it');
        assert.equal(popup.text, "This page and the extension's background run different builds of the extension, so runs may fail: reload the extension to run the build you loaded. Reload the extension");
        assert.equal(await world.browser.evaluate(popup.page, "document.querySelector('main').firstElementChild.id"), 'be-stale');
      } finally {
        await world.browser.closeTab(popup.page);
      }
      const before = await sources();
      assert.deepEqual([before.id, before.stale], [old, true], 'the old background still runs');
      assert.equal(before.text, "This page and the extension's background run different builds of the extension, so runs may fail: reload the extension to run the build you loaded. Reload the extension");
      // The person's click: the extension reloads (its pages close).
      await world.browser.click(before.page, '#be-stale-reload').catch(() => {});
      if (name === 'chromium') {
        // Chromium reloads an extension loaded from the command line disabled (its pages refused), so
        // that the page went is all this browser shows; Firefox shows the background on the new build.
        const gone = await settled(async () => before.page.isClosed() || !(await world.browser.evaluate(before.page, 'location.href').catch(() => null)));
        assert.ok(gone, 'the extension reloaded');
        return;
      }
      await world.browser.reconnect();
      // Every script of the new build, the runner's with the entry's: its id and the mark of its runs.js.
      const after = await sources();
      try {
        assert.deepEqual([after.id, after.stale], [`${rebuilt}-runs`, false]);
      } finally {
        await world.browser.closeTab(after.page);
      }
    });
  });

  test(`${name} won't load the repository's root as an extension: it has no manifest`, async () => {
    assert.match(String(await loadError(name, ROOT)), NO_MANIFEST[name]);
  });
}
