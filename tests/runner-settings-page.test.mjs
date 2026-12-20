// The Settings page (runner/settings-page.js, the redesign of 2026-12-19,
// step 5): its parts opened from an address, what is paused with Resume and
// Pause everywhere, the theme, the language said, whether updates wait, on
// a small fake DOM; and the page itself in its browser context.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { event, fakeDom, inBrowser, load, plain, ROOT, tick } from './helpers/runner.mjs';

const I18n = load('runner/i18n.js');
const PauseUi = load('runner/pause-ui.js');
// In its page runner/pause-ui.js loads before it (runner/settings.html).
globalThis.IlContoPauseUi = PauseUi;
const settings = load('runner/settings-page.js');

const IDS = ['be-status', 'ilconto', 'ilconto-title', 'sources', 'sources-title', 'be-add', 'be-add-title', 'updating', 'updating-title', 'pause', 'pause-title',
  'be-pauses-none', 'be-pauses', 'be-pause-everywhere-box', 'be-settings-until', 'be-settings-pause-all', 'catalogue', 'catalogue-title', 'be-waiting-host', 'be-waiting-none',
  'look', 'look-title', 'be-look-language', 'developers', 'developers-title'];

/** The page's DOM: its sections (each scrolled to when shown), its theme's three radios. */
function dom() {
  const { doc, byId } = fakeDom(IDS);
  const scrolled = [];
  for (const id of ['ilconto', 'sources', 'updating', 'pause', 'catalogue', 'look', 'developers']) byId(id).scrollIntoView = (o) => scrolled.push([id, o]);
  const radios = settings.THEMES.map((value) => Object.assign(doc.createElement('input'), { value, checked: false }));
  doc.querySelectorAll = (selector) => (selector === 'input[name="be-theme"]' ? radios : []);
  return { doc, byId, scrolled, radios };
}

/** The background, faked: its answers by action (a function, a value, or an Error), what it was sent; the storage. */
function fakeApi(answers = {}) {
  const sent = [];
  const local = { theme: 'dark' };
  const api = {
    sent,
    local,
    answers: { 'pause-view': { everywhere: null, sites: [] }, ...answers },
    runtime: {
      sendMessage: async (m) => {
        sent.push(m);
        const a = api.answers[m.action];
        if (a === undefined) return undefined;
        if (a instanceof Error) return { ok: false, error: { code: a.code, message: a.message } };
        return { ok: true, value: typeof a === 'function' ? a(m) : a };
      },
    },
    storage: {
      onChanged: event(),
      local: { get: async (k) => ({ [k]: local[k] }), set: async (o) => { Object.assign(local, o); sent.push(['set', o]); } },
    },
  };
  return api;
}

/** sidepanel/theme.js's, faked: what it was asked to apply and keep. */
const fakeTheme = () => {
  const did = [];
  return { did, apply: (c) => did.push(['apply', c]), writeCache: (c) => did.push(['cache', c]) };
};

const text = (node) => node.textContent;
const HOUR = Date.parse('2026-12-20T15:30:00');

test("what is paused, in the pause's words: everywhere (its Resume names it so), or each site", () => {
  const t = I18n.words('en');
  assert.deepEqual(settings.pausesOf({ everywhere: { until: 'resume' }, sites: [{ id: 's1', label: 'Example Bank', until: 'hour' }] }, t), [
    { id: 'everywhere', text: t('pause_paused_everywhere', { until: t('pause_until_resume') }), name: 'Everywhere' },
  ]);
  assert.deepEqual(settings.pausesOf({ everywhere: null, sites: [{ id: 's1', label: 'Example Bank', until: 'restart' }, { id: 's2', label: 'Example Store', until: HOUR }] }, t), [
    { id: 's1', text: t('pause_paused_on', { site: 'Example Bank', until: t('pause_until_restart') }), name: 'Example Bank' },
    { id: 's2', text: t('pause_paused_on', { site: 'Example Store', until: PauseUi.untilText(HOUR, t) }), name: 'Example Store' },
  ]);
  assert.deepEqual(settings.PARTS, ['ilconto', 'sources', 'add', 'updating', 'pause', 'catalogue', 'look', 'developers']);
});

test('Pause: none said; each site with Resume (named by it); Pause everywhere for how long; Resume of everywhere; what failed said in the one status region', async () => {
  const { doc, byId } = dom();
  const api = fakeApi();
  const page = settings.createSettings(doc, api, { theme: fakeTheme(), language: () => 'en' });
  // How long, the pause's own choices.
  assert.deepEqual(byId('be-settings-until').children.map((o) => [o.attrs.value, text(o)]), PauseUi.DURATIONS.map(([v, k]) => [v, I18n.say('en', k)]));
  assert.deepEqual(await page.loadPauses(), []);
  assert.deepEqual([byId('be-pauses-none').hidden, byId('be-pause-everywhere-box').hidden, byId('be-pauses').children.length], [false, false, 0]);
  // A site paused: listed with its Resume.
  api.answers['pause-view'] = { everywhere: null, sites: [{ id: 's1', label: 'Example Bank', domains: ['bank.example'], until: 'resume' }] };
  await page.loadPauses();
  const [item] = byId('be-pauses').children;
  assert.deepEqual([item.attrs['data-id'], text(item.children[0]), text(item.children[1]), item.children[1].attrs['aria-label']], ['s1', I18n.say('en', 'pause_paused_on', { site: 'Example Bank', until: I18n.say('en', 'pause_until_resume') }), 'Resume', 'Resume: Example Bank']);
  assert.equal(byId('be-pauses-none').hidden, true);
  api.answers.resume = { done: true };
  await item.children[1].click();
  assert.deepEqual(plain(api.sent.find((m) => m.action === 'resume')), { action: 'resume', id: 's1' });
  // Pause everywhere, for how long chosen; done but not all of it applied yet: said so.
  api.answers.pause = { done: false };
  api.answers['pause-view'] = { everywhere: { until: 'hour' }, sites: [] };
  byId('be-settings-until').value = 'restart';
  await Promise.all(byId('be-settings-pause-all').listeners.click.map((fn) => fn()));
  assert.deepEqual(plain(api.sent.find((m) => m.action === 'pause')), { action: 'pause', scope: 'everywhere', until: 'restart' });
  assert.deepEqual([text(byId('be-status')), byId('be-status').className], [I18n.say('en', PauseUi.UNFINISHED), 'be-status']);
  assert.deepEqual([byId('be-pause-everywhere-box').hidden, byId('be-pauses').children[0].children[1].attrs['aria-label']], [true, 'Resume: Everywhere']);
  // Refused: said as the pause says it; and what is paused can't be read: said too.
  api.answers.resume = Object.assign(new Error('x'), { code: 'tab_gone' });
  await page.act({ action: 'resume', id: 'everywhere' });
  assert.deepEqual([text(byId('be-status')), byId('be-status').className], [I18n.say('en', 'pause_said_tab_gone'), 'be-status error']);
  api.answers.resume = { done: true };
  delete api.answers['pause-view'];
  assert.equal(await page.act({ action: 'resume', id: 'everywhere' }), null);
  assert.deepEqual([text(byId('be-status')), byId('be-status').className], [I18n.say('en', 'pause_said_no_answer'), 'be-status error']);
  // The background's error with no code: the pause's own words.
  api.answers['pause-view'] = Object.assign(new Error('x'), { code: undefined });
  await page.act({ action: 'resume', id: 'everywhere' });
  assert.equal(text(byId('be-status')), I18n.say('en', 'pause_failed'));
});

test('its parts from the address: each section scrolled to, its heading focused; #add opens Add sources; another fragment, nothing', () => {
  const { doc, byId, scrolled } = dom();
  const page = settings.createSettings(doc, fakeApi(), { theme: fakeTheme() });
  assert.equal(page.go('ilconto'), true);
  assert.deepEqual([scrolled.at(-1), doc.activeElement], [['ilconto', { block: 'start' }], byId('ilconto-title')]);
  assert.equal(page.go('add'), true);
  assert.deepEqual([scrolled.at(-1), doc.activeElement, byId('be-add').open], [['sources', { block: 'start' }], byId('be-add-title'), true]);
  page.go('pause');
  assert.equal(doc.activeElement, byId('pause-title'));
  assert.equal(page.go(''), false);
  assert.equal(page.go('elsewhere'), false);
  assert.equal(scrolled.length, 3);
});

test('Look: the theme as kept, chosen here for every page (the panel follows it), changed elsewhere shown; the language said; Catalogue says when no update waits', async () => {
  const { doc, byId, radios } = dom();
  const api = fakeApi();
  const theme = fakeTheme();
  const page = settings.createSettings(doc, api, { theme, language: () => 'fr' });
  await page.show();
  assert.deepEqual(radios.map((r) => r.checked), [false, false, true], 'dark, as kept');
  assert.deepEqual([text(byId('be-look-language')), byId('be-look-language').attrs.lang], [I18n.say('fr', 'settings_language', { language: 'français' }), 'fr']);
  // Chosen: applied here, kept for the panel's first paint and for every page.
  radios[1].checked = true;
  await Promise.all(radios[1].listeners.change.map((fn) => fn()));
  assert.deepEqual(theme.did, [['apply', 'light'], ['cache', 'light']]);
  assert.equal(api.local.theme, 'light');
  // A radio unticked tells nothing.
  radios[0].checked = false;
  assert.deepEqual(radios[0].listeners.change.map((fn) => fn()), [null]);
  // Changed elsewhere (the panel's ◐): shown; a theme it doesn't know, as the system.
  api.storage.onChanged.fire({ theme: { newValue: 'system' } }, 'local');
  assert.deepEqual(radios.map((r) => r.checked), [true, false, false]);
  assert.equal(page.showTheme('sepia'), 'system');
  api.storage.onChanged.fire({ theme: { newValue: 'dark' } }, 'sync');
  assert.deepEqual(radios.map((r) => r.checked), [true, false, false], "another area's: nothing");
  // A pause changed elsewhere (the popup, an hour's pause ending): shown again.
  const asked = () => api.sent.filter((m) => m.action === 'pause-view').length;
  const before = asked();
  api.storage.onChanged.fire({ 'ilconto.pause': { newValue: {} } }, 'session');
  api.storage.onChanged.fire({ other: { newValue: 1 } }, 'local');
  await tick();
  assert.equal(asked(), before + 1);
  // Updates waiting: none, said so.
  page.showWaiting([]);
  assert.equal(byId('be-waiting-none').hidden, false);
  page.showWaiting([{ id: 'x' }]);
  assert.equal(byId('be-waiting-none').hidden, true);
  // What is paused can't be read as the page opens: said.
  delete api.answers['pause-view'];
  await page.show();
  assert.equal(text(byId('be-status')), I18n.say('fr', 'pause_said_no_answer'));
});

test('in its page: the panel theme, the updates waiting, its part from the address (and as it changes)', async () => {
  const { doc, byId } = dom();
  for (const id of ['be-repos', 'be-repos-empty']) byId('catalogue').appendChild(doc.createElement('div')).setAttribute('id', id);
  const api = fakeApi({ 'updates-waiting': [] });
  const windowListeners = {};
  const ctx = inBrowser(['runner/pause-ui.js', 'runner/waiting-ui.js', 'runner/settings-page.js'], {
    document: doc,
    chrome: api,
    PanelTheme: fakeTheme(),
    location: { hash: '#look' },
    addEventListener: (type, fn) => { windowListeners[type] = fn; },
  });
  await ctx.IlContoSettings.ready;
  assert.equal(doc.activeElement, byId('look-title'));
  assert.equal(byId('be-waiting-none').hidden, false);
  assert.equal(typeof ctx.IlContoSettingsWaiting.show, 'function');
  ctx.location.hash = '#pause';
  windowListeners.hashchange();
  assert.equal(doc.activeElement, byId('pause-title'));
  ctx.location.hash = '';
  windowListeners.hashchange();
  assert.equal(doc.activeElement, byId('pause-title'));
});

test('the page: one status region between its header and its sections, a link to each part, its scripts its own', () => {
  const html = fs.readFileSync(path.join(ROOT, 'runner/settings.html'), 'utf8');
  assert.deepEqual([...html.matchAll(/role="status"/g)].length, 1);
  assert.ok(html.indexOf('id="be-status"') > html.indexOf('</header>') && html.indexOf('id="be-status"') < html.indexOf('<main'));
  const parts = [...html.matchAll(/<section class="be-panel be-section" id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(parts, settings.PARTS.filter((p) => p !== 'add'));
  assert.deepEqual([...html.matchAll(/<a class="be-link" href="#([^"]+)"/g)].map((m) => m[1]), parts);
  for (const part of parts) assert.match(html, new RegExp(`<h2 class="be-section-title" id="${part}-title" tabindex="-1"`), part);
  for (const [, src] of html.matchAll(/<script src="([^"]+)"/g)) assert.doesNotMatch(src, /^[a-z]+:/, src);
  const body = html.slice(html.indexOf('<body'));
  assert.deepEqual([...body.matchAll(/>([^<>]*[A-Za-z][^<>]*)</g)].map((m) => m[1]).filter((x) => !/^\s*$/.test(x)), [], 'no English left in the page itself');
});
