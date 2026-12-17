// The catalogue updates waiting for approval, where a person looks
// (runner/waiting-ui.js, Design C of the usability assessment of
// 2026-11-29): how many wait, by name, with Review opening the catalogue at
// the first one's approval; one adapter's own on its Details page; live as
// the catalogue's storage changes; in English and French. Synthetic only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { event, fakeDom, inBrowser, load, tick } from './helpers/runner.mjs';

const waitingUi = load('runner/waiting-ui.js');
const I18n = load('runner/i18n.js');

const BANK = { repository: 'repo 1', repository_name: 'Example adapters', id: 'example.example-bank', name: 'Example Bank', version: '1.1.0', installed: '1.0.0', added: { hosts: ['api.bank.example'] } };
const STORE = { ...BANK, id: 'recipe.store.example', name: 'Example Store', version: '2026.12.0', installed: '2026.11.0' };

/** The browser, faked: the background's answer to `updates-waiting`, the tabs opened. */
function fakeApi(answer) {
  const opened = [];
  const asked = [];
  const api = {
    opened,
    asked,
    answer,
    runtime: {
      getURL: (f) => `chrome-extension://ext/${f}`,
      sendMessage: async (m) => {
        asked.push(m.action);
        if (api.answer instanceof Error) throw api.answer;
        return api.answer;
      },
    },
    tabs: { create: async (d) => opened.push(d.url) },
    storage: { onChanged: event() },
  };
  return api;
}

function mount(answer, options) {
  const { doc, byId } = fakeDom(['be-waiting-host']);
  const api = fakeApi(answer);
  const ui = waitingUi.createWaiting(doc, byId('be-waiting-host'), api, options);
  return { doc, byId, api, ui, host: byId('be-waiting-host') };
}

test('none waits: the block stays hidden and empty', async () => {
  for (const answer of [{ ok: true, value: [] }, { ok: false, error: { message: 'x' } }, undefined, { ok: true, value: null }, new Error('no background')]) {
    const { ui, host } = mount(answer);
    assert.deepEqual(await ui.show(), []);
    assert.equal(host.hidden, true);
    assert.equal(host.children.length, 0);
  }
});

test('one or several wait: how many, by name, with Review opening the catalogue at the first one\'s approval', async () => {
  const one = mount({ ok: true, value: [BANK] }, { language: 'en' });
  await one.ui.show();
  assert.equal(one.host.hidden, false);
  assert.equal(one.byId('be-waiting-text').textContent, '1 site script update waits for your approval: Example Bank.');
  const review = one.byId('be-waiting-review');
  assert.deepEqual([review.textContent, review.getAttribute('aria-label')], ['Review', 'Review: Example Bank'], 'its name starts with what it shows (WCAG 2.5.3)');
  await review.click();
  assert.deepEqual(one.api.opened, ['chrome-extension://ext/runner/catalogue.html?repository=repo%201&review=example.example-bank']);
  const two = mount({ ok: true, value: [BANK, STORE] }, { language: 'en' });
  assert.deepEqual((await two.ui.show()).map((u) => u.id), [BANK.id, STORE.id]);
  assert.equal(two.byId('be-waiting-text').textContent, '2 site script updates wait for your approval: Example Bank, Example Store.');
  await two.byId('be-waiting-review').click();
  assert.match(two.api.opened[0], /review=example\.example-bank$/, 'the first');
  assert.equal(two.ui.shown.length, 2);
});

test("an adapter's Details page: its own update only, said with its versions", async () => {
  const mine = mount({ ok: true, value: [BANK, STORE] }, { adapter: STORE.id, language: 'en' });
  assert.deepEqual((await mine.ui.show()).map((u) => u.id), [STORE.id]);
  assert.equal(mine.byId('be-waiting-text').textContent, I18n.say('en', 'updates_this', { name: 'Example Store', version: '2026.12.0', installed: '2026.11.0' }));
  assert.match(mine.byId('be-waiting-text').textContent, /^An update of Example Store waits for your approval: version 2026\.12\.0 asks for more than 2026\.11\.0/);
  const other = mount({ ok: true, value: [BANK] }, { adapter: 'nope' });
  await other.ui.show();
  assert.equal(other.host.hidden, true);
});

test('in French, where the browser speaks it; English where no table does', async () => {
  const fr = mount({ ok: true, value: [BANK, STORE] }, { language: 'fr-CA' });
  await fr.ui.show();
  assert.equal(fr.byId('be-waiting-text').textContent, '2 mises à jour de scripts de site attendent votre approbation : Example Bank, Example Store.');
  assert.equal(fr.byId('be-waiting-review').textContent, 'Examiner');
  assert.equal(fr.byId('be-waiting').getAttribute('lang'), 'fr');
  const ja = mount({ ok: true, value: [BANK] }, { language: 'ja' });
  await ja.ui.show();
  assert.equal(ja.byId('be-waiting-review').textContent, 'Review');
  assert.equal(ja.byId('be-waiting').getAttribute('lang'), 'en');
});

test('live: a change of the catalogue\'s or the adapters\' storage asks again; others, or another area, don\'t', async () => {
  const { ui, api, host } = mount({ ok: true, value: [] });
  await ui.show();
  assert.equal(host.hidden, true);
  api.answer = { ok: true, value: [BANK] };
  api.storage.onChanged.fire({ 'ilconto.activity': {} }, 'local');
  api.storage.onChanged.fire({ 'ilconto.catalogue.listed': {} }, 'session');
  await tick();
  assert.equal(host.hidden, true);
  for (const key of ['ilconto.catalogue.listed', 'ilconto.recipes', 'ilconto.adapters']) {
    api.answer = { ok: true, value: [BANK] };
    api.storage.onChanged.fire({ [key]: {} }, 'local');
    await tick();
    assert.equal(host.hidden, false, key);
    api.answer = { ok: true, value: [] };
    api.storage.onChanged.fire({ [key]: {} }, 'local');
    await tick();
    assert.equal(host.hidden, true, `${key}: approved, it goes`);
  }
  assert.equal(waitingUi.watched('ilconto.recipes.x'), false);
  // A page without storage events (none here): drawn once.
  const { doc, byId } = fakeDom(['be-waiting-host']);
  const quiet = fakeApi({ ok: true, value: [] });
  delete quiet.storage;
  assert.deepEqual(await waitingUi.createWaiting(doc, byId('be-waiting-host'), quiet).show(), []);
});

test('in its page the file gives IlContoWaitingUi, mounted in #be-waiting-host', async () => {
  const { doc, byId } = fakeDom(['be-waiting-host']);
  const api = fakeApi({ ok: true, value: [BANK] });
  const ctx = inBrowser(['runner/waiting-ui.js'], { document: doc, chrome: api, navigator: { language: 'fr' } });
  const { ui, ready } = ctx.IlContoWaitingUi.mount(ctx, { adapter: BANK.id });
  await ready;
  assert.equal(byId('be-waiting-host').hidden, false);
  assert.equal(ui.shown.length, 1);
  assert.equal(byId('be-waiting-review').textContent, 'Examiner', "the browser's language by default");
  const firefox = inBrowser(['runner/waiting-ui.js'], { document: fakeDom(['be-waiting-host']).doc, browser: fakeApi({ ok: true, value: [] }) });
  assert.deepEqual([...await firefox.IlContoWaitingUi.mount(firefox).ready], []);
  assert.equal(waitingUi.reviewPath(BANK), 'runner/catalogue.html?repository=repo%201&review=example.example-bank');
});
