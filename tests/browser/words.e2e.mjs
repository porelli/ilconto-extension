// SPDX-License-Identifier: AGPL-3.0-or-later
// The extension's words in a French browser (ADR-1096): the background
// answers a refusal as a code with its values (runner/i18n.js's coded
// errors), and the Settings page words it in the page's language, French
// here, as it does its own lines; the build carries the word tables
// (`_locales`, runner/locales.js). Chromium with `locale: 'fr-FR'`, Firefox
// with French as its languages.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { until } from './exporting.mjs';

const FRENCH = { locale: 'fr-FR', prefs: { 'intl.accept_languages': 'fr', 'intl.locale.requested': 'fr' } };

for (const name of BROWSERS) {
  describe(`the extension's words in a French ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name, FRENCH);
    });
    after(async () => {
      await world.close();
    });

    test("a refusal of the background's is said in French in Settings, from its code", async () => {
      // Settings › Sources, Add sources open (#add).
      const page = await world.browser.page('runner/settings.html#add');
      const row = '#be-add-list li[data-key="bundled:example.example-bank"]';
      try {
        assert.equal(await world.browser.evaluate(page, 'navigator.language.slice(0, 2)'), 'fr');
        // Once the page has shown its sources (none) and what may be added: until then the
        // sections above the box grow, and a click could land beside it as it moves (Firefox).
        await until(() => world.browser.evaluate(page, `!document.getElementById('be-src-empty').hidden && document.getElementById('be-add').open && Boolean(document.querySelector('${row}'))`));
        await world.browser.evaluate(page, `(() => {
          const box = document.querySelector('${row} input[type="checkbox"]');
          if (!box.checked) box.click();
          const url = document.querySelector('${row} input[type="url"]');
          url.value = 'https://elsewhere.example/';
          url.dispatchEvent(new Event('input'));
          return true;
        })()`);
        await world.browser.evaluate(page, "document.getElementById('be-src-add').scrollIntoView({ block: 'center' })");
        // A start page off the adapter's sites: the background refuses (`url_invalid`), the page words it.
        await world.browser.click(page, '#be-src-add');
        const said = await until(() => world.browser.evaluate(page, "document.getElementById('be-status').textContent"));
        assert.match(said, /^la page où démarre une exécution est une page https de bank\.example/);
      } finally {
        await world.browser.closeTab(page);
      }
    });
  });
}
