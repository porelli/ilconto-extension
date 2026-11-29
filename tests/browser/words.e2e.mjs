// SPDX-License-Identifier: AGPL-3.0-or-later
// The extension's words in a French browser (ADR-1096): the background
// answers a refusal as a code with its values (runner/i18n.js's coded
// errors), and the sources page words it in the page's language, French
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

    test("a refusal of the background's is said in French on the sources page, from its code", async () => {
      const page = await world.browser.page('runner/export.html');
      try {
        assert.equal(await world.browser.evaluate(page, 'navigator.language.slice(0, 2)'), 'fr');
        await until(() => world.browser.evaluate(page, "document.getElementById('be-to-files').checked"));
        // Once the page has shown its sources (none) and what may be added: until then the
        // sections above the box grow, and a click could land beside it as it moves (Firefox).
        await until(() => world.browser.evaluate(page, "!document.getElementById('be-src-empty').hidden && document.getElementById('be-src-choice').options.length > 0"));
        // Nowhere to send it: the background refuses (`no_destination`), the page words it.
        await world.browser.click(page, '#be-to-files');
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-to-files').checked"), false, 'the click took the box');
        await world.browser.click(page, '#be-export-all');
        const said = await until(() => world.browser.evaluate(page, "document.getElementById('be-ex-status').textContent"));
        assert.equal(said, 'choisissez où cela va : votre Il Conto, des fichiers, ou les deux');
      } finally {
        await world.browser.closeTab(page);
      }
    });
  });
}
