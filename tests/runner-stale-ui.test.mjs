// "Reload the extension" when a page and the background run different builds
// (runner/stale-ui.js, ADR-1002 amendment of 2026-11-29): the popup's, the
// side panel's and the sources page's notice, on a small fake DOM.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fakeDom, load } from './helpers/runner.mjs';

const Stale = load('runner/stale-ui.js');
const I18n = load('runner/i18n.js');
const IDS = ['be-stale', 'be-stale-text', 'be-stale-reload'];

/** The browser, faked: the background's answer to `build-id` (`answer(m)`), what it was sent, its reloads. */
function fakeApi(answer) {
  const api = { sent: [], reloads: 0 };
  api.runtime = {
    getURL: (f) => `chrome-extension://ext/${f}`,
    sendMessage: async (m) => {
      api.sent.push(m);
      return answer(m);
    },
    reload: () => {
      api.reloads += 1;
    },
  };
  return api;
}

test('the page\'s build is its build-info.json\'s id; none without a readable one', async () => {
  const api = fakeApi(() => null);
  const asked = [];
  const file = (response) => async (url) => {
    asked.push(url);
    if (response instanceof Error) throw response;
    return response;
  };
  assert.equal(await Stale.pageBuild(api, file({ ok: true, json: async () => ({ id: 'aaaa000011112222' }) })), 'aaaa000011112222');
  assert.equal(asked[0], 'chrome-extension://ext/build-info.json');
  assert.equal(await Stale.pageBuild(api, file({ ok: true, json: async () => ({ version: '1.0.0' }) })), null);
  assert.equal(await Stale.pageBuild(api, file({ ok: true, json: async () => null })), null);
  assert.equal(await Stale.pageBuild(api, file({ ok: false })), null);
  assert.equal(await Stale.pageBuild(api, file(new Error('gone'))), null);
});

test('stale when the background runs another build, knows no build-id or doesn\'t answer; never for a page not built', async () => {
  const mine = 'aaaa000011112222';
  assert.equal(await Stale.isStale(fakeApi(() => ({ ok: true, value: mine })), mine), false);
  assert.equal(await Stale.isStale(fakeApi(() => ({ ok: true, value: 'bbbb000011112222' })), mine), true);
  assert.equal(await Stale.isStale(fakeApi(() => undefined), mine), true);
  assert.equal(await Stale.isStale(fakeApi(() => ({ ok: false })), mine), true);
  assert.equal(await Stale.isStale(fakeApi(() => { throw new Error('Receiving end does not exist.'); }), mine), true);
  const unbuilt = fakeApi(() => ({ ok: true, value: mine }));
  assert.equal(await Stale.isStale(unbuilt, null), false);
  assert.deepEqual(unbuilt.sent, [], 'never asked');
});

test('the notice shows and hides with the builds, in the page\'s words, and its button reloads the extension', async () => {
  const { doc, byId } = fakeDom(IDS);
  let theirs = 'bbbb000011112222';
  const api = fakeApi(() => ({ ok: true, value: theirs }));
  const ui = Stale.createStale(doc, api, { buildId: async () => 'aaaa000011112222' });
  assert.equal(await ui.check(), true);
  assert.equal(byId('be-stale').hidden, false);
  assert.equal(byId('be-stale-reload').textContent, 'Reload the extension');
  assert.equal(byId('be-stale').getAttribute('lang'), 'en');
  await byId('be-stale-reload').click();
  assert.equal(api.reloads, 1);
  theirs = 'aaaa000011112222';
  assert.equal(await ui.check(), false);
  assert.equal(byId('be-stale').hidden, true);
  // In French where the page speaks it.
  const fr = fakeDom(IDS);
  const french = Stale.createStale(fr.doc, fakeApi(() => undefined), { buildId: async () => 'aaaa000011112222', words: () => I18n.words(I18n.language('fr-FR')) });
  assert.equal(await french.check(), true);
  assert.deepEqual([fr.byId('be-stale-reload').textContent, fr.byId('be-stale').getAttribute('lang')], ['Recharger l’extension', 'fr']);
  assert.match(fr.byId('be-stale-text').textContent, /^Cette page et l’arrière-plan de l’extension/);
});

test('mounted in a page: its own build-info.json against the background\'s', async () => {
  const { doc, byId } = fakeDom(IDS);
  const api = fakeApi(() => ({ ok: true, value: 'bbbb000011112222' }));
  const fetched = [];
  const root = { document: doc, chrome: api, fetch(url) { fetched.push([this, url]); return Promise.resolve({ ok: true, json: async () => ({ id: 'aaaa000011112222' }) }); } };
  const { ui, ready } = Stale.mount(root);
  assert.equal(await ready, true);
  assert.equal(fetched[0][0], root, 'the page\'s own fetch, called on it');
  assert.equal(byId('be-stale').hidden, false);
  assert.equal(typeof ui.check, 'function');
  // Firefox's namespace first.
  const ff = fakeDom(IDS);
  const browser = fakeApi(() => ({ ok: true, value: 'aaaa000011112222' }));
  assert.equal(await Stale.mount({ document: ff.doc, browser, chrome: api, fetch: async () => ({ ok: true, json: async () => ({ id: 'aaaa000011112222' }) }) }).ready, false);
  assert.equal(browser.sent.length, 1);
});
