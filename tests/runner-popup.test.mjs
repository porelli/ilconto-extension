// The toolbar popup (runner/popup.js): the panel, the pause, the last
// notice, on a small fake DOM.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { inBrowser, load, plain, tick } from './helpers/runner.mjs';

const popup = load('runner/popup.js');

/** Just enough DOM for the popup: elements by id, children, text, events. */
function dom(ids) {
  const make = () => {
    const el = {
      children: [], dataset: {}, hidden: false, className: '', value: 'resume', listeners: {},
      get textContent() { return el.children.map((c) => c.textContent).join(''); },
      set textContent(v) { el.children = [{ textContent: String(v) }]; },
      replaceChildren: (...kids) => { el.children = kids; },
      addEventListener: (type, fn) => { (el.listeners[type] ||= []).push(fn); },
      click: () => Promise.all((el.listeners.click || []).map((fn) => fn())),
    };
    return el;
  };
  const byId = Object.fromEntries(ids.map((id) => [id, make()]));
  return { byId, doc: { getElementById: (id) => byId[id], createElement: make } };
}
const IDS = ['be-pause-state', 'be-pause-choose', 'be-until', 'be-pause-site', 'be-pause-all', 'be-resume', 'be-notice', 'be-notice-text', 'be-notice-hosts', 'be-notice-seen', 'be-open-panel', 'be-open-export', 'be-popup-status'];

const SITE = { label: 'Example Bank', domains: ['bank.example'] };
const NOTICE = {
  notice: { text: 'During this run, something on the page tried to reach evil.example. It was blocked.', blocked: [{ host: 'evil.example', method: 'GET', at: '2026-11-24T10:01:02Z' }, { host: 'pixel.test', method: null, at: '2026-11-24T10:01:03Z' }] },
  seen: false,
};

/** The background, faked: the pause it keeps, what it was sent. */
function fakeApi(over = {}) {
  const sent = [];
  let state = { host: 'bank.example', site: SITE, paused: null, notice: null };
  const api = {
    sent,
    set state(v) { state = v; },
    runtime: {
      getURL: (f) => `chrome-extension://ext/${f}`,
      sendMessage: async (m) => {
        sent.push(m);
        if (m.action === 'pause-state') return { ok: true, value: state };
        if (m.action === 'pause' && m.tabId === 99) return { ok: false, error: { message: "the extension doesn't run on elsewhere.example" } };
        if (m.action === 'pause') {
          state = { ...state, paused: m.scope === 'everywhere' ? { scope: 'everywhere', until: m.until } : { scope: 'site', id: 'bank.example', label: 'Example Bank', until: m.until } };
          return { ok: true, value: null };
        }
        if (m.action === 'resume') {
          state = { ...state, paused: null };
          return { ok: true, value: null };
        }
        if (m.action === 'notice-seen') {
          state = { ...state, notice: { ...state.notice, seen: true } };
          return { ok: true, value: null };
        }
        return undefined;
      },
    },
    sidePanel: { open: async (d) => sent.push(['sidePanel', d]) },
    sidebarAction: { open: async () => sent.push(['sidebar']) },
    tabs: { query: async () => [{ id: 7, windowId: 3 }], create: async (d) => sent.push(['tab', d]) },
    ...over,
  };
  return api;
}

test('how long, and what the popup says of each state', () => {
  assert.equal(popup.untilText('resume'), 'until you resume');
  assert.equal(popup.untilText('restart'), 'until the browser restarts');
  const at = new Date(2026, 10, 24, 9, 5).getTime();
  assert.equal(popup.untilText(at), 'until 09:05');
  assert.deepEqual(popup.describe({ site: SITE, paused: null }), { text: 'The extension runs on Example Bank.', resume: null, site: 'Pause on Example Bank', all: true });
  assert.deepEqual(popup.describe({ site: null, paused: null }), { text: "The extension doesn't run on this page.", resume: null, site: false, all: true });
  assert.deepEqual(popup.describe({ site: SITE, paused: { scope: 'site', id: 'bank.example', label: 'Example Bank', until: 'resume' } }), {
    text: 'Paused on Example Bank, until you resume. Nothing of the extension runs there.', resume: 'bank.example', site: false, all: true,
  });
  assert.deepEqual(popup.describe({ site: SITE, paused: { scope: 'everywhere', until: 'restart' } }), {
    text: 'Paused everywhere, until the browser restarts. Nothing of the extension runs on any site.', resume: 'everywhere', site: false, all: false,
  });
  assert.match(popup.blockedLine({ host: 'evil.example', method: 'GET', at: new Date(2026, 10, 24, 10, 1, 2).toISOString() }), /^evil\.example: GET at 10:01:02$/);
  assert.match(popup.blockedLine({ host: 'pixel.test', method: null, at: new Date(2026, 10, 24, 10, 1, 3).toISOString() }), /^pixel\.test: a request at 10:01:03$/);
});

test('pause on this site for a while, say so, resume; everywhere; a site it doesn\'t run on', async () => {
  const { byId, doc } = dom(IDS);
  const api = fakeApi();
  const p = popup.createPopup(doc, api, false);
  await p.show({ id: 7, windowId: 3 });
  assert.equal(byId['be-pause-state'].textContent, 'The extension runs on Example Bank.');
  assert.equal(byId['be-pause-site'].textContent, 'Pause on Example Bank');
  assert.deepEqual([byId['be-pause-site'].hidden, byId['be-resume'].hidden, byId['be-notice'].hidden], [false, true, true]);
  byId['be-until'].value = 'hour';
  await byId['be-pause-site'].click();
  assert.deepEqual(api.sent.find((m) => m.action === 'pause'), { action: 'pause', scope: 'site', tabId: 7, until: 'hour' });
  assert.match(byId['be-pause-state'].textContent, /^Paused on Example Bank, /);
  assert.deepEqual([byId['be-pause-site'].hidden, byId['be-resume'].hidden, byId['be-resume'].dataset.id], [true, false, 'bank.example']);
  await byId['be-resume'].click();
  assert.deepEqual(api.sent.find((m) => m.action === 'resume'), { action: 'resume', id: 'bank.example' });
  assert.equal(byId['be-pause-state'].textContent, 'The extension runs on Example Bank.');
  await byId['be-pause-all'].click();
  assert.match(byId['be-pause-state'].textContent, /^Paused everywhere/);
  assert.deepEqual([byId['be-pause-all'].hidden, byId['be-pause-choose'].hidden], [true, true]);
  await byId['be-resume'].click();
  // A failure is said in the popup.
  await p.show({ id: 99 });
  await p.pause('site');
  assert.equal(byId['be-popup-status'].textContent, "the extension doesn't run on elsewhere.example");
  assert.equal(byId['be-popup-status'].className, 'be-status error');
  const silent = fakeApi();
  silent.runtime.sendMessage = async () => undefined;
  await assert.rejects(popup.createPopup(doc, silent, false).show({ id: 1 }), /the extension didn't answer/);
});

test("the last run's notice: shown with its hosts until dismissed", async () => {
  const { byId, doc } = dom(IDS);
  const api = fakeApi();
  api.state = { host: 'bank.example', site: SITE, paused: null, notice: NOTICE };
  const p = popup.createPopup(doc, api, false);
  await p.show({ id: 7 });
  assert.equal(byId['be-notice'].hidden, false);
  assert.equal(byId['be-notice-text'].textContent, NOTICE.notice.text);
  assert.equal(byId['be-notice-hosts'].children.length, 2);
  await byId['be-notice-seen'].click();
  assert.deepEqual(api.sent.at(-2), { action: 'notice-seen' });
  assert.equal(byId['be-notice'].hidden, true);
});

test('the panel: Chrome\'s side panel for the window, Firefox\'s sidebar', async () => {
  for (const firefox of [false, true]) {
    const { byId, doc } = dom(IDS);
    const api = fakeApi();
    const p = popup.createPopup(doc, api, firefox);
    await p.show({ id: 7, windowId: 3 });
    await byId['be-open-panel'].click();
    assert.deepEqual(api.sent.at(-1), firefox ? ['sidebar'] : ['sidePanel', { windowId: 3 }]);
  }
});

test('the export page opens in a tab of its own', async () => {
  const { byId, doc } = dom(IDS);
  const api = fakeApi();
  await popup.createPopup(doc, api, false).show({ id: 7, windowId: 3 });
  await byId['be-open-export'].click();
  assert.deepEqual(api.sent.at(-1), ['tab', { url: 'chrome-extension://ext/runner/export.html' }]);
});

test('in its page the file shows the active tab, and tells Firefox from Chrome', async () => {
  const { byId, doc } = dom(IDS);
  const api = fakeApi();
  const ctx = inBrowser(['runner/popup.js'], { document: doc, chrome: api });
  await tick();
  assert.equal(byId['be-pause-state'].textContent, 'The extension runs on Example Bank.');
  assert.deepEqual(plain(api.sent[0]), { action: 'pause-state', tabId: 7 });
  assert.equal(typeof ctx.IlContoPopup.pause, 'function');
  assert.equal(popup.isFirefox({ browser: { runtime: { getBrowserInfo() {} } } }), true);
  assert.equal(popup.isFirefox({ browser: { runtime: {} } }), false);
});
