// The pause's controls (runner/pause-ui.js), the toolbar popup's and the
// side panel's: what they say of each state, pausing and resuming, the last
// notice, the keyboard's place, the changes made from the other copy, and
// the side panel's following of the active tab; on a small fake DOM.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { event, fakeDom, inBrowser, load, plain, tick } from './helpers/runner.mjs';

const ui = load('runner/pause-ui.js');
const I18n = load('runner/i18n.js');
/** A key's English words. */
const en = (key, params) => I18n.say('en', key, params);

const SITE = { label: 'Example Bank', domains: ['bank.example'] };
const NOTICE = {
  notice: { text: 'During this run, something on the page tried to reach evil.example. It was blocked.', blocked: [{ host: 'evil.example', method: 'GET', at: '2026-11-24T10:01:02Z' }, { host: 'pixel.test', method: null, at: '2026-11-24T10:01:03Z' }] },
  seen: false,
};

/** The background, faked: the pause it keeps per tab (tab 8 is on no site), what it was sent. */
function fakeApi(over = {}) {
  const sent = [];
  let state = { host: 'bank.example', site: SITE, paused: null, notice: null };
  const api = {
    sent,
    set state(v) { state = v; },
    get state() { return state; },
    runtime: {
      getURL: (f) => `chrome-extension://ext/${f}`,
      sendMessage: async (m) => {
        sent.push(m);
        if (m.action === 'pause-state') return { ok: true, value: m.tabId === 8 ? { host: null, site: null, paused: state.paused && state.paused.scope === 'everywhere' ? state.paused : null, notice: state.notice } : state };
        if (m.action === 'pause' && m.tabId === 99) return { ok: false, error: { code: 'not_supported', message: "the extension doesn't run on elsewhere.example" } };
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
    storage: { onChanged: event() },
    tabs: { query: async () => [{ id: 7, windowId: 3 }], create: async (d) => sent.push(['tab', d]), onActivated: event(), onUpdated: event() },
    windows: { getCurrent: async () => ({ id: 3 }) },
    ...over,
  };
  return api;
}

const asked = (api) => api.sent.filter((m) => m.action === 'pause-state').length;

test('how long, and what the controls say of each state', () => {
  assert.equal(ui.untilText('resume'), 'until you resume');
  assert.equal(ui.untilText('restart'), 'until the browser restarts');
  const at = new Date(2026, 10, 24, 9, 5).getTime();
  assert.equal(ui.untilText(at), 'until 09:05');
  assert.deepEqual(ui.describe({ site: SITE, paused: null }), { text: 'The extension runs on Example Bank.', resume: null, site: 'Pause on Example Bank', all: true });
  assert.deepEqual(ui.describe({ site: null, paused: null }), { text: "The extension doesn't run on this page.", resume: null, site: false, all: true });
  assert.deepEqual(ui.describe({ site: undefined, paused: null }), { text: "The extension couldn't check this page just now.", resume: null, site: false, all: true });
  assert.deepEqual(ui.describe({ site: SITE, paused: { scope: 'site', id: 'bank.example', label: 'Example Bank', until: 'resume' } }), {
    text: 'Paused on Example Bank, until you resume. Nothing of the extension runs there.', resume: 'bank.example', site: false, all: true,
  });
  assert.deepEqual(ui.describe({ site: SITE, paused: { scope: 'everywhere', until: 'restart' } }), {
    text: 'Paused everywhere, until the browser restarts. Nothing of the extension runs on any site.', resume: 'everywhere', site: false, all: false,
  });
  assert.match(ui.blockedLine({ host: 'evil.example', method: 'GET', at: new Date(2026, 10, 24, 10, 1, 2).toISOString() }), /^evil\.example: GET at 10:01:02$/);
  assert.match(ui.blockedLine({ host: 'pixel.test', method: null, at: new Date(2026, 10, 24, 10, 1, 3).toISOString() }), /^pixel\.test: a request at 10:01:03$/);
  assert.match(ui.blockedLine({ host: 'pixel.test', method: 'GET', at: new Date(2026, 10, 24, 10, 1, 4).toISOString(), note: 'A synthetic pixel, not needed, blocked' }), /^pixel\.test \(A synthetic pixel, not needed, blocked\): GET at 10:01:04$/);
  // A known page write, with the URL its manifest writes (ADR-1011's amendment of 2026-11-27).
  assert.match(ui.blockedLine({ host: 'bank.example', method: 'POST', at: new Date(2026, 10, 24, 10, 1, 5).toISOString(), note: 'A synthetic beacon', known: { method: 'POST', url: 'https://bank.example/rb_{id}' } }), /^bank\.example \(A synthetic beacon\): POST https:\/\/bank\.example\/rb_\{id\} at 10:01:05$/);
  // A write with its path, "with a query" where it had one (ADR-1002 decision 27).
  assert.match(ui.blockedLine({ host: 'bank.example', method: 'POST', at: new Date(2026, 10, 24, 10, 1, 6).toISOString(), path: '/__page/keepalive', query: true }), /^bank\.example: POST \/__page\/keepalive with a query at 10:01:06$/);
  assert.match(ui.blockedLine({ host: 'bank.example', method: 'PUT', at: new Date(2026, 10, 24, 10, 1, 7).toISOString(), path: '/a', query: false }), /^bank\.example: PUT \/a at 10:01:07$/);
});

test('the controls are made in their host, labelled, in the keyboard\'s order', () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  ui.createPauseUi(doc, byId('be-pause-host'), fakeApi());
  const [pause, notice, row] = byId('be-pause-host').children;
  assert.deepEqual([pause.id, notice.id, notice.hidden], ['be-pause', 'be-notice', true]);
  // Then the adapters page: a text link, in a tab of its own.
  assert.equal(row.children[0].id, 'be-open-adapters');
  assert.equal(byId('be-open-adapters').textContent, 'Site scripts and their details');
  assert.equal(byId('be-open-adapters').getAttribute('href'), 'chrome-extension://ext/runner/adapters.html');
  assert.equal(pause.getAttribute('aria-labelledby'), 'be-pause-title');
  assert.equal(byId('be-pause-title').textContent, 'On this site');
  assert.equal(byId('be-notice-title').textContent, 'The last run');
  assert.equal(byId('be-pause-state').getAttribute('role'), 'status');
  assert.equal(byId('be-pause-status').getAttribute('role'), 'alert');
  // Resume, then how long, then what to pause, then the site's adapters' Details.
  assert.deepEqual(pause.children.map((c) => c.id), [undefined, 'be-pause-state', 'be-resume', 'be-pause-choose', 'be-pause-status', 'be-site-details']);
  const [label, until, site, all] = byId('be-pause-choose').children;
  assert.deepEqual([label.getAttribute('for'), label.textContent], ['be-until', 'For how long']);
  assert.deepEqual([until.id, site.id, all.id], ['be-until', 'be-pause-site', 'be-pause-all']);
  assert.deepEqual(until.children.map((o) => [o.getAttribute('value'), o.textContent]), ui.DURATIONS.map(([value, key]) => [value, en(key)]));
  assert.equal(until.value, 'resume');
  assert.deepEqual([site.getAttribute('type'), site.className, all.textContent], ['button', 'be-action-btn secondary', 'Pause everywhere']);
  assert.equal(byId('be-notice-hosts').getAttribute('aria-label'), 'What was blocked');
});

test("bare, on the side panel's screen of a source: the controls alone, no notice or adapters link, no status region of its own (the screen has one)", () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  ui.createPauseUi(doc, byId('be-pause-host'), fakeApi(), { embedded: true, bare: true });
  assert.deepEqual(byId('be-pause-host').children.map((c) => c.id), ['be-pause']);
  assert.equal(byId('be-pause-state').getAttribute('role'), null);
  assert.equal(byId('be-pause-more-title').textContent, 'Pause…');
  assert.deepEqual(byId('be-pause').children.map((c) => c.id), ['be-pause-state', 'be-resume', 'be-pause-more', 'be-pause-status', 'be-site-details']);
  // The popup's: no Details either (the panel has them).
  const popup = fakeDom(['be-pause-host']);
  ui.createPauseUi(popup.doc, popup.byId('be-pause-host'), fakeApi(), { embedded: true, bare: true, details: false });
  assert.deepEqual(popup.byId('be-pause').children.map((c) => c.id), ['be-pause-state', 'be-resume', 'be-pause-more', 'be-pause-status']);
  // With the page's one status region (`say`): what failed said there too, its line no alert of its own.
  const routed = fakeDom(['be-pause-host']);
  const said = [];
  const r = ui.createPauseUi(routed.doc, routed.byId('be-pause-host'), fakeApi(), { embedded: true, bare: true, say: (text) => said.push(text) });
  assert.equal(routed.byId('be-pause-status').getAttribute('role'), null);
  r.said('The extension didn\'t answer.');
  r.said('');
  assert.deepEqual([said, routed.byId('be-pause-status').textContent], [["The extension didn't answer."], '']);
});

test('where adapters\' details are: the site\'s adapters\' Details and the adapters page, each in a tab of its own', async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi();
  const p = ui.createPauseUi(doc, byId('be-pause-host'), api);
  // A site no adapter of which is installed (a content script's): no Details.
  await p.show({ id: 7, windowId: 3 });
  assert.equal(byId('be-site-details').hidden, true);
  assert.deepEqual(byId('be-site-details').children, []);
  // Two adapters of the site: a link each, named for it.
  api.state = { ...api.state, site: { ...SITE, adapters: [{ id: 'ilconto.bank', name: 'Example Bank' }, { id: 'local.my bank', name: 'My bank' }] } };
  await p.show({ id: 7, windowId: 3 });
  const links = byId('be-site-details').children;
  assert.equal(byId('be-site-details').hidden, false);
  assert.deepEqual(links.map((a) => [a.textContent, a.className, a.getAttribute('href')]), [
    ['Details of Example Bank', 'be-link be-site-adapter', 'chrome-extension://ext/runner/adapter-details.html?id=ilconto.bank'],
    ['Details of My bank', 'be-link be-site-adapter', 'chrome-extension://ext/runner/adapter-details.html?id=local.my%20bank'],
  ]);
  // A click opens it in a tab, not in the popup or the panel.
  let prevented = 0;
  await Promise.all(links[1].listeners.click.map((fn) => fn({ preventDefault: () => { prevented += 1; } })));
  assert.equal(prevented, 1);
  assert.deepEqual(api.sent.at(-1), ['tab', { url: 'chrome-extension://ext/runner/adapter-details.html?id=local.my%20bank' }]);
  await byId('be-open-adapters').click();
  assert.deepEqual(api.sent.at(-1), ['tab', { url: 'chrome-extension://ext/runner/adapters.html' }]);
  assert.equal(ui.ADAPTERS, 'runner/adapters.html');
  assert.equal(ui.detailsPage('a b'), 'runner/adapter-details.html?id=a%20b');
  // A page on no site: none again.
  await p.show({ id: 8, windowId: 3 });
  assert.equal(byId('be-site-details').hidden, true);
});

test('pause on this site for a while, say so, resume; everywhere; a site it doesn\'t run on', async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi();
  const p = ui.createPauseUi(doc, byId('be-pause-host'), api);
  assert.equal(p.tab, null);
  await p.show({ id: 7, windowId: 3 });
  assert.deepEqual(p.tab, { id: 7, windowId: 3 });
  assert.equal(byId('be-pause-state').textContent, 'The extension runs on Example Bank.');
  assert.equal(byId('be-pause-site').textContent, 'Pause on Example Bank');
  assert.deepEqual([byId('be-pause-site').hidden, byId('be-resume').hidden, byId('be-notice').hidden], [false, true, true]);
  byId('be-until').value = 'hour';
  await byId('be-pause-site').click();
  assert.deepEqual(api.sent.find((m) => m.action === 'pause'), { action: 'pause', scope: 'site', tabId: 7, until: 'hour' });
  assert.match(byId('be-pause-state').textContent, /^Paused on Example Bank, /);
  assert.deepEqual([byId('be-pause-site').hidden, byId('be-resume').hidden, byId('be-resume').dataset.id], [true, false, 'bank.example']);
  await byId('be-resume').click();
  assert.deepEqual(api.sent.find((m) => m.action === 'resume'), { action: 'resume', id: 'bank.example' });
  assert.equal(byId('be-pause-state').textContent, 'The extension runs on Example Bank.');
  await byId('be-pause-all').click();
  assert.match(byId('be-pause-state').textContent, /^Paused everywhere/);
  assert.deepEqual([byId('be-pause-all').hidden, byId('be-pause-choose').hidden], [true, true]);
  await byId('be-resume').click();
  // A failure is said in the controls, and cleared by the next success.
  await p.show({ id: 99 });
  await p.pause('site');
  assert.equal(byId('be-pause-status').textContent, "The extension doesn't run on this page, so there is nothing to pause here.");
  assert.equal(byId('be-pause-status').className, 'be-status error');
  await p.show({ id: 7 });
  await p.pause('everywhere');
  assert.deepEqual([byId('be-pause-status').textContent, byId('be-pause-status').className], ['', 'be-status']);
  const silent = fakeApi();
  silent.runtime.sendMessage = async () => undefined;
  await assert.rejects(ui.createPauseUi(doc, byId('be-pause-host'), silent).show({ id: 1 }), /The extension didn't answer/);
});

test('an answer that comes after a newer one is not shown', async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi();
  const answers = [];
  const real = api.runtime.sendMessage;
  api.runtime.sendMessage = (m) => new Promise((resolve) => answers.push(() => real(m).then(resolve)));
  const p = ui.createPauseUi(doc, byId('be-pause-host'), api);
  const first = p.show({ id: 7 });
  const second = p.show({ id: 8 });
  await answers[1]();
  assert.equal((await second).text, "The extension doesn't run on this page.");
  await answers[0]();
  assert.equal(await first, null);
  assert.equal(byId('be-pause-state').textContent, "The extension doesn't run on this page.");
});

test("the last run's notice: shown with its hosts until dismissed", async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi();
  api.state = { host: 'bank.example', site: SITE, paused: null, notice: NOTICE };
  const p = ui.createPauseUi(doc, byId('be-pause-host'), api);
  await p.show({ id: 7 });
  assert.equal(byId('be-notice').hidden, false);
  assert.equal(byId('be-notice-text').textContent, NOTICE.notice.text);
  assert.equal(byId('be-notice-hosts').children.length, 2);
  // A notice the background coded (runner/runs.js): worded in the page's language.
  const coded = { ...NOTICE, notice: { ...NOTICE.notice, words: globalThis.IlContoI18n.list([globalThis.IlContoI18n.coded('run_notice_tried', { hosts: 'evil.example' })]) } };
  p.render({ ...api.state, notice: coded });
  assert.equal(byId('be-notice-text').textContent, NOTICE.notice.text, 'the same words, from their code');
  await byId('be-notice-seen').click();
  assert.deepEqual(api.sent.at(-2), { action: 'notice-seen', adapter: '' });
  assert.equal(byId('be-notice').hidden, true);
  // Another site's notice (the usability review of 2026-12-11): named, never under this site's; dismissed by its adapter.
  const other = { ...NOTICE, adapter: { kind: 'bundled', id: 'example.example-bank' }, name: 'Example Bank' };
  p.render({ ...api.state, notice: null, other });
  assert.deepEqual([byId('be-notice').hidden, byId('be-notice-title').textContent], [false, "Example Bank's last run"]);
  api.state = { ...api.state, notice: null, other: { ...other, seen: true } };
  await byId('be-notice-seen').click();
  assert.deepEqual(api.sent.at(-2), { action: 'notice-seen', adapter: 'example.example-bank' });
  assert.equal(byId('be-notice').hidden, true);
  // This site's own comes first, under "The last run".
  p.render({ ...api.state, notice: { ...NOTICE, adapter: { id: 'mine' } }, other });
  assert.equal(byId('be-notice-title').textContent, 'The last run');
});

test("the keyboard stays on the controls when the one it was on goes away", async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi();
  api.state = { host: 'bank.example', site: SITE, paused: null, notice: NOTICE };
  const p = ui.createPauseUi(doc, byId('be-pause-host'), api);
  await p.show({ id: 7 });
  byId('be-pause-site').focus();
  await byId('be-pause-site').click();
  assert.equal(doc.activeElement, byId('be-resume'), 'paused: on Resume');
  await byId('be-resume').click();
  assert.equal(doc.activeElement, byId('be-pause-site'), 'resumed: on Pause');
  byId('be-pause-all').focus();
  await byId('be-pause-all').click();
  assert.equal(doc.activeElement, byId('be-resume'), 'everywhere: Pause everywhere went too');
  await byId('be-resume').click();
  byId('be-notice-seen').focus();
  await byId('be-notice-seen').click();
  assert.equal(doc.activeElement, byId('be-pause-site'), 'dismissed: on Pause');
  // On a control that stays, or elsewhere, the keyboard stays where it is.
  byId('be-pause-all').focus();
  await p.show({ id: 7 });
  assert.equal(doc.activeElement, byId('be-pause-all'));
  byId('be-until').focus();
  await byId('be-pause-site').click();
  assert.equal(doc.activeElement, byId('be-until'));
});

test('a change of the pause or the notice, made elsewhere, is shown at once; other changes are not asked about', async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi();
  const p = ui.createPauseUi(doc, byId('be-pause-host'), api);
  api.storage.onChanged.fire({ 'ilconto.pause': {} }, 'local');
  await tick();
  assert.equal(asked(api), 0, 'no tab yet');
  await p.show({ id: 7 });
  api.state = { ...api.state, paused: { scope: 'site', id: 'bank.example', label: 'Example Bank', until: 'restart' } };
  api.storage.onChanged.fire({ 'ilconto.pause': {} }, 'session');
  await tick();
  assert.match(byId('be-pause-state').textContent, /^Paused on Example Bank, until the browser restarts/);
  api.state = { ...api.state, notice: NOTICE };
  api.storage.onChanged.fire({ 'ilconto.notice': {} }, 'local');
  await tick();
  assert.equal(byId('be-notice').hidden, false);
  const before = asked(api);
  api.storage.onChanged.fire({ theme: {} }, 'local');
  await tick();
  assert.equal(asked(api), before);
  // A failure meanwhile is said plainly, never in its own words, and the
  // state shown stays; the next answer clears it.
  const real = api.runtime.sendMessage;
  api.runtime.sendMessage = async () => ({ ok: false, error: { code: 'aborted', message: 'The operation was aborted.' } });
  api.storage.onChanged.fire({ 'ilconto.pause': {} }, 'local');
  await tick();
  assert.equal(byId('be-pause-status').textContent, en(ui.FAILED));
  assert.match(byId('be-pause-state').textContent, /^Paused on Example Bank/);
  assert.equal(byId('be-resume').hidden, false, 'Resume stays');
  api.runtime.sendMessage = real;
  api.storage.onChanged.fire({ 'ilconto.pause': {} }, 'local');
  await tick();
  assert.equal(byId('be-pause-status').textContent, '');
});

test('the side panel follows its window\'s active tab and the page loading in it, never its own tab', async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi();
  api.tabs.getCurrent = async () => ({ id: 50 });
  const p = ui.createPauseUi(doc, byId('be-pause-host'), api, { follow: true });
  assert.equal((await p.start()).text, 'The extension runs on Example Bank.');
  assert.deepEqual(p.tab, { id: 7, windowId: 3 });
  api.tabs.onActivated.fire({ tabId: 8, windowId: 3 });
  await tick();
  assert.deepEqual(p.tab, { id: 8, windowId: 3 });
  assert.equal(byId('be-pause-state').textContent, "The extension doesn't run on this page.");
  for (const info of [{ tabId: 7, windowId: 4 }, { tabId: 50, windowId: 3 }]) {
    api.tabs.onActivated.fire(info);
    await tick();
    assert.deepEqual(p.tab, { id: 8, windowId: 3 }, 'another window\'s, or its own');
  }
  // The shown tab loads a page, or goes elsewhere: shown again; another tab's load is not.
  let before = asked(api);
  api.tabs.onUpdated.fire(8, { status: 'complete' });
  api.tabs.onUpdated.fire(8, { url: 'https://bank.example/' });
  await tick();
  assert.equal(asked(api), before + 2);
  before = asked(api);
  api.tabs.onUpdated.fire(8, { status: 'loading' });
  api.tabs.onUpdated.fire(7, { status: 'complete' });
  await tick();
  assert.equal(asked(api), before);
  // A failure is said plainly.
  api.runtime.sendMessage = async () => ({ ok: false, error: { code: 'failed', message: 'no tab 9' } });
  api.tabs.onActivated.fire({ tabId: 9, windowId: 3 });
  await tick();
  assert.equal(byId('be-pause-status').textContent, en(ui.FAILED));
  assert.deepEqual(p.tab, { id: 9, windowId: 3 });
});

test("showFrom: the side panel's one follower moves it to a tab, saying plainly what failed (S16 of 2026-12-17)", async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi();
  const p = ui.createPauseUi(doc, byId('be-pause-host'), api);
  assert.equal((await p.showFrom({ id: 8, windowId: 3 })).text, "The extension doesn't run on this page.");
  assert.deepEqual(p.tab, { id: 8, windowId: 3 });
  api.runtime.sendMessage = async () => ({ ok: false, error: { code: 'failed', message: 'no tab 9' } });
  assert.equal(await p.showFrom({ id: 9, windowId: 3 }), null);
  assert.equal(byId('be-pause-status').textContent, en(ui.FAILED));
});

test('without a window or a tab of its own it follows every window\'s active tab; the popup follows none', async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi({ windows: undefined });
  const p = ui.createPauseUi(doc, byId('be-pause-host'), api, { follow: true });
  await p.start();
  api.tabs.onActivated.fire({ tabId: 8, windowId: 4 });
  await tick();
  assert.deepEqual(p.tab, { id: 8, windowId: 4 });
  api.tabs.getCurrent = async () => undefined;
  const q = ui.createPauseUi(doc, byId('be-pause-host'), fakeApi({ tabs: api.tabs }), { follow: true });
  await q.start();
  const popupApi = fakeApi();
  await ui.createPauseUi(doc, byId('be-pause-host'), popupApi).start();
  assert.deepEqual([popupApi.tabs.onActivated.listeners.length, popupApi.tabs.onUpdated.listeners.length], [0, 0]);
});

test('in a page: mounted in #be-pause-host, on the active tab; a failure is said', async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi();
  const ctx = inBrowser(['runner/pause-ui.js'], { document: doc, chrome: api });
  const { ui: mounted, ready } = ctx.IlContoPauseUi.mount(ctx, { follow: true });
  await ready;
  assert.equal(byId('be-pause-state').textContent, 'The extension runs on Example Bank.');
  assert.deepEqual(plain(mounted.tab), { id: 7, windowId: 3 });
  assert.equal(api.tabs.onActivated.listeners.length, 1);
  const other = fakeDom(['be-pause-host']);
  const silent = fakeApi();
  silent.runtime.sendMessage = async () => undefined;
  const firefox = inBrowser(['runner/pause-ui.js'], { document: other.doc, browser: silent });
  await firefox.IlContoPauseUi.mount(firefox).ready;
  assert.equal(other.byId('be-pause-status').textContent, en(ui.SAID.no_answer));
});

test('what a failure says: a plain sentence by its code, never its own words', () => {
  assert.equal(ui.sentence({ code: 'not_supported', message: 'x' }), en(ui.SAID.not_supported));
  assert.equal(ui.sentence({ code: 'tab_gone' }), 'That tab has closed.');
  assert.equal(ui.sentence({ code: 'sites_unknown' }), en(ui.SAID.sites_unknown));
  assert.equal(ui.sentence({ code: 'no_answer' }), en(ui.SAID.no_answer));
  for (const error of [{ code: 'aborted', message: 'The operation was aborted.' }, { code: 'failed', message: 'TypeError: x is undefined' }, new Error('raw'), null, undefined]) {
    assert.equal(ui.sentence(error), en(ui.FAILED));
  }
  for (const text of [...Object.values(ui.SAID), en(ui.FAILED), ui.UNFINISHED]) assert.doesNotMatch(text, /abort|error|exception|undefined/i);
});

test('an action that failed after it was done (the browser aborted a step) is no failure: the state shows it, with Resume, and nothing is said', async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi();
  const real = api.runtime.sendMessage;
  // The pause is kept, then a step after it is aborted: the answer is an error.
  api.runtime.sendMessage = async (m) => {
    const answer = await real(m);
    return m.action === 'pause' || m.action === 'resume' || m.action === 'notice-seen' ? { ok: false, error: { code: 'aborted', message: 'The operation was aborted.' } } : answer;
  };
  api.state = { ...api.state, notice: NOTICE };
  const p = ui.createPauseUi(doc, byId('be-pause-host'), api);
  await p.show({ id: 7 });
  await p.pause('site');
  assert.match(byId('be-pause-state').textContent, /^Paused on Example Bank/);
  assert.deepEqual([byId('be-resume').hidden, byId('be-pause-status').textContent], [false, '']);
  await p.resume();
  assert.equal(byId('be-pause-state').textContent, 'The extension runs on Example Bank.');
  assert.equal(byId('be-pause-status').textContent, '');
  await p.pause('everywhere');
  assert.deepEqual([byId('be-pause-state').textContent.startsWith('Paused everywhere'), byId('be-pause-status').textContent], [true, '']);
  await p.resume();
  await p.seen();
  assert.deepEqual([byId('be-notice').hidden, byId('be-pause-status').textContent], [true, '']);
});

test('an action that failed and changed nothing is said plainly; one done but not all of it says so', async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi();
  const real = api.runtime.sendMessage;
  const p = ui.createPauseUi(doc, byId('be-pause-host'), api);
  await p.show({ id: 7 });
  api.runtime.sendMessage = async (m) => (m.action === 'pause' ? { ok: false, error: { code: 'aborted', message: 'The operation was aborted.' } } : real(m));
  await p.pause('site');
  assert.deepEqual([byId('be-pause-status').textContent, byId('be-resume').hidden], [en(ui.FAILED), true]);
  // Done, but something was still to apply.
  api.runtime.sendMessage = async (m) => {
    const answer = await real(m);
    return m.action === 'pause' ? { ok: true, value: { done: false } } : answer;
  };
  await p.pause('site');
  assert.deepEqual([byId('be-pause-status').textContent, byId('be-resume').hidden], [en(ui.UNFINISHED), false]);
  // A state shown again elsewhere doesn't clear what an action said.
  await p.refresh();
  assert.equal(byId('be-pause-status').textContent, en(ui.UNFINISHED));
  api.runtime.sendMessage = async (m) => {
    const answer = await real(m);
    return m.action === 'resume' ? { ok: true, value: { done: true } } : answer;
  };
  await p.resume();
  assert.equal(byId('be-pause-status').textContent, '');
  // Its state not read again either: said, and the state shown before stays.
  api.runtime.sendMessage = async () => ({ ok: false, error: { code: 'aborted', message: 'The operation was aborted.' } });
  assert.equal(await p.pause('site'), null);
  assert.deepEqual([byId('be-pause-status').textContent, byId('be-pause-state').textContent], [en(ui.FAILED), 'The extension runs on Example Bank.']);
  // The pause was kept but its state couldn't be read: said, not taken as done.
  api.runtime.sendMessage = async (m) => (m.action === 'pause-state' ? { ok: false, error: { code: 'aborted' } } : real(m));
  api.state = { ...api.state, paused: { scope: 'site', id: 'bank.example', label: 'Example Bank', until: 'resume' } };
  p.render(api.state);
  await p.pause('site');
  assert.equal(byId('be-pause-status').textContent, en(ui.FAILED));
});

test('no answer at first (Chrome\'s worker starting again): asked once more; a failure that came after a newer answer is not said', async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi();
  const real = api.runtime.sendMessage;
  let failures = 1;
  api.runtime.sendMessage = async (m) => {
    if (failures > 0) {
      failures -= 1;
      throw new Error('Could not establish connection. Receiving end does not exist.');
    }
    return real(m);
  };
  const p = ui.createPauseUi(doc, byId('be-pause-host'), api);
  assert.equal((await p.show({ id: 7 })).text, 'The extension runs on Example Bank.');
  failures = 2;
  await assert.rejects(p.show({ id: 7 }), (error) => error.code === 'no_answer');
  // An older ask that fails after a newer one answered says nothing.
  const answers = [];
  api.runtime.sendMessage = (m) => new Promise((resolve) => answers.push((ok) => (ok ? real(m).then(resolve) : resolve({ ok: false, error: { code: 'failed' } }))));
  const first = p.refresh();
  const second = p.show({ id: 7 });
  answers[1](true);
  await second;
  answers[0](false);
  assert.equal(await first, null);
  assert.equal(byId('be-pause-status').textContent, '');
  assert.equal(p.state.host, 'bank.example');
});

test('in the side panel (embedded) the controls open its one "On this site" block: no section or heading of their own, the notice a part of it; in French where the browser speaks it', async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi();
  api.state = { ...api.state, notice: NOTICE };
  const p = ui.createPauseUi(doc, byId('be-pause-host'), api, { embedded: true, language: 'fr-CA' });
  const [pause, notice] = byId('be-pause-host').children;
  assert.deepEqual([pause.tagName, pause.id, pause.getAttribute('aria-labelledby'), byId('be-pause-title')], ['DIV', 'be-pause', null, null]);
  assert.deepEqual([notice.tagName, notice.className, notice.children[0].tagName], ['SECTION', 'be-pause be-subsection', 'H3']);
  await p.show({ id: 7, windowId: 3 });
  assert.equal(byId('be-pause-state').textContent, 'L’extension s’exécute sur Example Bank.');
  assert.equal(byId('be-pause-site').textContent, 'Mettre en pause sur Example Bank');
  assert.equal(byId('be-notice-title').textContent, 'La dernière exécution');
  assert.match(byId('be-notice-hosts').children[1].textContent, /^pixel\.test : une requête à \d\d:\d\d:03$/);
  await p.pause('site');
  assert.equal(byId('be-pause-state').textContent, 'En pause sur Example Bank, jusqu’à ce que vous repreniez. Rien de l’extension ne s’y exécute.');
  assert.equal(p.words.lang, 'fr');
  // Every word of the pause has its French (the popup shows it first).
  const keys = Object.keys(I18n.TABLES.en).filter((k) => k.startsWith('pause_'));
  assert.deepEqual(keys.filter((k) => I18n.langOf('fr', k) !== 'fr'), []);
});

test('in the side panel how long and what to pause fold under one "Pause..." (the usability review of 2026-12-11): the state in one line; with the fold closed, the keyboard goes to it', async () => {
  const { doc, byId } = fakeDom(['be-pause-host']);
  const api = fakeApi();
  const p = ui.createPauseUi(doc, byId('be-pause-host'), api, { embedded: true });
  await p.show({ id: 7, windowId: 3 });
  const more = byId('be-pause-more');
  assert.deepEqual([more.tagName, more.open === true, more.hidden, byId('be-pause-more-title').textContent], ['DETAILS', false, false, en('pause_menu')]);
  // The fold holds the choice: how long, on this site, everywhere.
  assert.equal(more.children[0], byId('be-pause-more-title'));
  assert.equal(more.children[1], byId('be-pause-choose'));
  more.open = true;
  byId('be-pause-site').focus();
  await byId('be-pause-site').click();
  assert.equal(doc.activeElement, byId('be-resume'), 'paused: on Resume');
  assert.equal(more.hidden, false, 'Pause everywhere still offered');
  // Paused everywhere: nothing left to choose, the fold goes.
  await p.pause('everywhere');
  assert.equal(more.hidden, true);
  // Resumed with the fold closed: its Pause... has the keyboard.
  more.open = false;
  byId('be-resume').focus();
  await byId('be-resume').click();
  assert.equal(more.hidden, false);
  assert.equal(doc.activeElement, byId('be-pause-more-title'));
});
