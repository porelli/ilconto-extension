// The toolbar popup (runner/popup.js): the pause's controls (runner/pause-ui.js,
// tested on their own), the panel and the export page, on a small fake DOM.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { event, fakeDom, inBrowser, load, plain, tick } from './helpers/runner.mjs';
import './helpers/source-pages.mjs';

const popup = load('runner/popup.js');
const pauseUi = load('runner/pause-ui.js');
const I18n = load('runner/i18n.js');

const IDS = ['be-stale', 'be-stale-text', 'be-stale-reload', 'be-pause-host', 'be-waiting-host', 'be-browsing-host', 'be-activity-host', 'be-open-panel', 'be-open-export'];
const STATE = { host: 'bank.example', site: { label: 'Example Bank', domains: ['bank.example'] }, paused: null, notice: null };

/** The browser, faked: the background's answer, what it was sent. */
function fakeApi() {
  const sent = [];
  return {
    sent,
    runtime: {
      getURL: (f) => `chrome-extension://ext/${f}`,
      sendMessage: async (m) => {
        sent.push(m);
        return { ok: true, value: m.action === 'pause-state' ? STATE : null };
      },
    },
    storage: { onChanged: event(), local: { get: async () => ({}) } },
    sidePanel: { open: async (d) => sent.push(['sidePanel', d]) },
    sidebarAction: { open: async () => sent.push(['sidebar']) },
    tabs: { query: async () => [{ id: 7, windowId: 3 }], create: async (d) => sent.push(['tab', d]), onActivated: event(), onUpdated: event() },
  };
}

function made(firefox = false) {
  const { doc, byId } = fakeDom(IDS);
  const api = fakeApi();
  const controls = pauseUi.createPauseUi(doc, byId('be-pause-host'), api);
  return { byId, api, p: popup.createPopup(doc, api, firefox, controls) };
}

test('the popup is the pause\'s controls: it shows, pauses, resumes and dismisses through them', async () => {
  const { byId, api, p } = made();
  assert.equal((await p.show({ id: 7, windowId: 3 })).text, 'The extension runs on Example Bank.');
  assert.equal(byId('be-pause-site').textContent, 'Pause on Example Bank');
  await p.pause('site');
  await p.resume();
  await p.seen();
  assert.deepEqual(api.sent.filter((m) => m.action !== 'pause-state').map((m) => m.action), ['pause', 'resume', 'notice-seen']);
  assert.equal(p.render(STATE).site, 'Pause on Example Bank');
});

test('the panel: Chrome\'s side panel for the window, Firefox\'s sidebar', async () => {
  for (const firefox of [false, true]) {
    const { byId, api, p } = made(firefox);
    await p.show({ id: 7, windowId: 3 });
    await byId('be-open-panel').click();
    assert.deepEqual(api.sent.at(-1), firefox ? ['sidebar'] : ['sidePanel', { windowId: 3 }]);
  }
});

test('the export page opens in a tab of its own', async () => {
  const { byId, api, p } = made();
  await p.show({ id: 7, windowId: 3 });
  await byId('be-open-export').click();
  assert.deepEqual(api.sent.at(-1), ['tab', { url: 'chrome-extension://ext/runner/export.html' }]);
});

test('in its page the file shows the active tab, and tells Firefox from Chrome', async () => {
  const { doc, byId } = fakeDom(IDS);
  const api = fakeApi();
  // Its static words, from the word tables (data-i18n).
  byId('be-open-panel').setAttribute('data-i18n', 'popup_open_panel');
  doc.querySelectorAll = () => [byId('be-open-panel')];
  const ctx = inBrowser(['runner/pause-ui.js', 'vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/activity-ui.js', 'runner/stale-ui.js', 'runner/waiting-ui.js', 'runner/popup.js'], { document: doc, chrome: api });
  await tick();
  assert.equal(byId('be-open-panel').textContent, 'Open the panel');
  assert.equal(byId('be-pause-state').textContent, 'The extension runs on Example Bank.');
  assert.deepEqual(plain(api.sent.find((m) => m.action === 'pause-state')), { action: 'pause-state', tabId: 7 });
  assert.equal(typeof ctx.IlContoPopup.pause, 'function');
  // The catalogue updates waiting for approval (runner/waiting-ui.js): none, so their place stays hidden.
  assert.ok(api.sent.some((m) => m.action === 'updates-waiting'));
  assert.equal(byId('be-waiting-host').hidden, true);
  // A page not built (no build-info.json): never asked whether it is stale, nothing said.
  assert.equal(byId('be-stale').hidden, true);
  assert.equal(api.sent.some((m) => m.action === 'build-id'), false);
  // The run's domains: none yet, so their place stays hidden.
  assert.equal(ctx.IlContoPopupActivity.shown, null);
  assert.equal(byId('be-activity-host').hidden, true);
  // The tab's domains (ADR-1021): asked of the background for the active tab.
  assert.deepEqual(plain(api.sent.find((m) => m.action === 'browsing-state')), { action: 'browsing-state', tabId: 7 });
  assert.equal(typeof ctx.IlContoPopupBrowsing.show, 'function');
  assert.equal(api.tabs.onActivated.listeners.length, 0, "the popup's tab doesn't change");
  assert.equal(popup.isFirefox({ browser: { runtime: { getBrowserInfo() {} } } }), true);
  assert.equal(popup.isFirefox({ browser: { runtime: {} } }), false);
});

test('"Export all…" says it opens the sources, in the page\'s language, English where no table speaks it; the run card follows the tab\'s site', async () => {
  const wordsOf = (lang) => ({ update: I18n.say(lang, 'popup_update'), updateHint: I18n.say(lang, 'popup_update_hint') });
  for (const [language, want] of [['en', wordsOf('en')], ['fr-FR', wordsOf('fr')], ['ja', wordsOf('en')]]) {
    const { doc, byId } = fakeDom(IDS);
    const api = fakeApi();
    popup.createPopup(doc, api, false, pauseUi.createPauseUi(doc, byId('be-pause-host'), api), { language });
    assert.deepEqual([byId('be-open-export').textContent, byId('be-open-export').getAttribute('title'), byId('be-open-export').getAttribute('lang')], [want.update, want.updateHint, { en: 'en', 'fr-FR': 'fr', ja: 'en' }[language]]);
  }
  assert.notEqual(wordsOf('fr').update, wordsOf('en').update);
  // Over a tab of broker.example: its site's last run, asked by its host.
  const { doc, byId } = fakeDom(IDS);
  const api = fakeApi();
  api.tabs.get = async (id) => (id === 7 ? { id, url: 'https://broker.example/portfolio' } : Promise.reject(new Error('No tab')));
  const sites = [];
  const domains = { forSite: async (host) => sites.push(host) };
  const p = popup.createPopup(doc, api, false, pauseUi.createPauseUi(doc, byId('be-pause-host'), api), { domains });
  assert.equal((await p.show({ id: 7, windowId: 3 })).text, 'The extension runs on Example Bank.');
  assert.equal(await p.follow({ id: 8 }), null, 'a tab gone: the latest of any site');
  assert.equal(await p.follow(null), null);
  assert.deepEqual(sites, ['broker.example', null]);
  // Without a run card, nothing to follow.
  assert.equal(await made().p.follow({ id: 7 }), null);
});

test('the sites a tab reached are the tab the pause is over (S16 of 2026-12-17: one answer per tab)', async () => {
  const { doc, byId } = fakeDom(IDS);
  const api = fakeApi();
  const shown = [];
  const browsing = { show: async (id) => shown.push(id) };
  const p = popup.createPopup(doc, api, false, pauseUi.createPauseUi(doc, byId('be-pause-host'), api), { browsing });
  await p.show({ id: 9, windowId: 3 });
  await p.show(null).catch(() => null);
  assert.deepEqual(shown, [9], 'that tab, none for no tab');
});

test('the popup says "Reload the extension" when the background runs another build, as the panel does (finding #15)', async () => {
  for (const [theirs, stale] of [['aaaa000011112222', false], ['bbbb000011112222', true], [undefined, true]]) {
    const { doc, byId } = fakeDom(IDS);
    doc.querySelectorAll = () => [];
    const api = fakeApi();
    const ask = api.runtime.sendMessage;
    api.runtime.sendMessage = async (m) => (m.action === 'build-id' ? (theirs === undefined ? undefined : { ok: true, value: theirs }) : ask(m));
    let reloaded = 0;
    api.runtime.reload = () => { reloaded += 1; };
    const asked = [];
    const fetch = async (url) => {
      asked.push(url);
      return { ok: true, json: async () => ({ id: 'aaaa000011112222' }) };
    };
    const ctx = inBrowser(['runner/pause-ui.js', 'vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/activity-ui.js', 'runner/stale-ui.js', 'runner/waiting-ui.js', 'runner/popup.js'], { document: doc, chrome: api, fetch });
    await tick();
    await tick();
    assert.ok(asked.includes('chrome-extension://ext/build-info.json'), 'its own build');
    assert.equal(byId('be-stale').hidden, !stale, String(theirs));
    assert.equal(byId('be-stale-reload').textContent, 'Reload the extension');
    assert.match(byId('be-stale-text').textContent, /^This page and the extension's background run different builds/);
    await byId('be-stale-reload').click();
    assert.equal(reloaded, 1);
    assert.equal(typeof ctx.IlContoPopupStale.check, 'function');
  }
});
