// SPDX-License-Identifier: AGPL-3.0-or-later
// The adapters page's filter, in both browsers (usability finding #23 of
// 2026-11-29): a person types a name or a domain and sees only the adapters
// that match, with how many of how many; "Clear the filter" brings every
// one back; where they come from narrows them; nothing matching says so.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, settled, suite } from './harness.mjs';

for (const name of BROWSERS) {
  describe(`the adapters page's filter in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
    });
    after(() => world.close());

    test('by a domain typed, by where they come from, cleared: only the adapters that match, counted', async () => {
      const page = await world.browser.page('runner/adapters.html');
      const shown = async () => JSON.parse(await world.browser.evaluate(page, "JSON.stringify([...document.querySelectorAll('#be-list > li')].filter((li) => !li.hidden).map((li) => li.dataset.id))"));
      const text = (id) => world.browser.evaluate(page, `document.getElementById(${JSON.stringify(id)}).textContent`);
      try {
        let all = [];
        await settled(async () => (all = await shown().catch(() => [])).length > 0);
        assert.ok(all.length > 10, `the bundled adapters listed (${all.length})`);
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-filter').hidden"), false);
        assert.equal(await text('be-filter-count'), '', 'nothing said before a filter');
        // Typed as a person types it, into the field.
        await world.browser.click(page, '#be-filter-text');
        for (const key of 'refused.example') await world.browser.press(page, key);
        let only = [];
        await settled(async () => (only = await shown()).length === 1);
        assert.deepEqual(only, ['test.refused'], 'its domain api.refused.example');
        assert.equal(await text('be-filter-count'), `Site scripts shown: 1 of ${all.length}`);
        // Cleared: every one back, the field empty and focused.
        await world.browser.click(page, '#be-filter-clear');
        assert.deepEqual(await shown(), all);
        assert.deepEqual(JSON.parse(await world.browser.evaluate(page, "JSON.stringify([document.getElementById('be-filter-text').value, document.activeElement.id, document.getElementById('be-filter-clear').hidden])")), ['', 'be-filter-text', true]);
        // By where they come from: the choices are only those listed (here, bundled ones).
        const origins = JSON.parse(await world.browser.evaluate(page, "JSON.stringify([...document.getElementById('be-filter-origin').options].map((o) => o.value))"));
        assert.deepEqual(origins, ['', 'bundled']);
        await world.browser.evaluate(page, "(() => { const s = document.getElementById('be-filter-origin'); s.value = 'bundled'; s.dispatchEvent(new Event('change')); })()");
        assert.deepEqual(await shown(), all);
        // Only those that need an update: none has, said so.
        await world.browser.click(page, '#be-filter-update');
        assert.deepEqual(await shown(), []);
        assert.equal(await text('be-filter-count'), 'No site script matches: change the filter, or clear it.');
      } finally {
        await world.browser.closeTab(page);
      }
    });
  });
}
