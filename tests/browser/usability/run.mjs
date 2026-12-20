// SPDX-License-Identifier: AGPL-3.0-or-later
// The extension's usability run (docs/usability/2026-11-29-extension-usability-assessment.md),
// in Chromium and Firefox with the test build and the synthetic sites (Il
// Conto's three examples, served at once, and a stand-in Il Conto on this
// computer): every surface audited (tests/browser/usability/audit.mjs) at the
// popup's width, the side panel's and a full page's, light and dark, and
// the tasks done as a person does them, from the popup or the side panel,
// by clicks and keys on the pages (never by the background's actions, but
// for what a test sets up: the person's sign-in on a site, a run having
// happened), each counting its clicks, fields and keys and timing itself.
// What a person sets up is in Settings (runner/settings.html, the redesign of 2026-12-19,
// step 5), opened from the panel (its chip, ⚙, "Add sources", "Change", a screen's "Remove
// and the rest") in a tab of its own, as a person would; the panel shows the runs.
// The states no task passes through (Export all waiting, the catalogue, Build, Publish) are
// tests/browser/usability/states.mjs's. Measured, never asserted (no suite picks it up: it
// isn't `*.e2e.mjs`).
//
//   node tests/browser/usability/run.mjs [out-dir]   # default usability-results/
//   ILCONTO_BROWSERS=firefox node tests/browser/usability/run.mjs
//   node tests/browser/usability/report.mjs [out-dir]   # the tables

import fs from 'node:fs';
import path from 'node:path';

import { BROWSERS, example, suite } from '../harness.mjs';
import { TEST_BOOTSTRAP } from '../extension.mjs';
import { fakeIlConto } from '../ilconto.mjs';
import { serve, signedIn, sleep } from '../exporting.mjs';
import { Sites } from '../sites.mjs';
import { audit } from './audit.mjs';
import { states } from './states.mjs';
import { adapterPack, manifestOf, minisignKeys, repositoryFiles } from '../../helpers/catalogue.mjs';

const OUT = path.resolve(process.argv[2] || 'usability-results');
const REGISTRY = 'https://rdap.registry.example/rdap/';
const rdap = (value, type = 'application/rdap+json') => ({ status: 200, type, body: Buffer.from(JSON.stringify(value)) });
const card = (props) => ['vcard', [['version', {}, 'text', '4.0'], ...props]];
const POPUP = [340, 600];
const PANEL = [360, 860];
const NARROW = [320, 700];
const PAGE = [1280, 900];

/** A person's hands on `browser`: each click, field and key counted. */
function person(browser) {
  const count = { clicks: 0, fields: 0, keys: 0 };
  const visible = (page, sel) => browser.evaluate(page, `(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n || !n.checkVisibility()) return false; n.scrollIntoView({ block: 'center' }); return !n.disabled; })()`);
  const waitFor = async (page, sel, tries = 100) => {
    for (let i = 0; i < tries; i += 1) {
      if (await visible(page, sel)) return true;
      await sleep(100);
    }
    throw new Error(`nothing to press at ${sel}`);
  };
  return {
    count,
    waitFor,
    async click(page, sel) {
      await waitFor(page, sel);
      try {
        await browser.click(page, sel);
      } catch {
        // Firefox's pointer stays in the viewport: scrolled to it again, once.
        await sleep(300);
        await waitFor(page, sel);
        await browser.click(page, sel);
      }
      count.clicks += 1;
    },
    /** A field typed in (its value set, as typing ends: input and change). */
    async type(page, sel, value) {
      await waitFor(page, sel);
      await browser.evaluate(page, `(() => { const n = document.querySelector(${JSON.stringify(sel)}); n.focus(); n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      count.fields += 1;
    },
    async key(page, key) {
      await browser.press(page, key);
      count.keys += 1;
    },
  };
}

/**
 * What the side panel says of the export (the redesign of 2026-12-19): the screen shown (its
 * name, status region and last run), else its home's sources.
 */
const PROGRESS = `(() => {
  const on = !document.getElementById('be-source').hidden;
  return (on ? ['be-screen-name', 'be-screen-status', 'be-result'] : ['be-home-list']).map((id) => document.getElementById(id).innerText.trim()).join(' | ').replace(/\\s+/g, ' ');
})()`;

/** When the export the page shows started (null: none yet), read before the person starts one. */
const STARTED = '(IlContoExportPage.state && IlContoExportPage.state.started_at) || null';

/**
 * The end of an export the person just started on `page`: its progress, once an export started
 * after `before` (STARTED, read before the press) has ended there (a run that ends as the one
 * before did says the same words, so the words can't tell).
 */
async function ended(browser, page, before, ms = 60000) {
  return until(async () => {
    const over = await browser.evaluate(page, `(() => { const s = IlContoExportPage.state; return Boolean(s && s.started_at && s.started_at !== ${JSON.stringify(before)} && !s.running && !document.getElementById('be-export-all').disabled); })()`);
    // The panel's screen says how its run ended, once nothing runs.
    return over ? browser.evaluate(page, PROGRESS) : null;
  }, ms);
}

/** Until `fn()` answers something truthy, or `ms`; answers it (or null). */
async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(100);
  }
  return null;
}

async function measure(name) {
  const dir = path.join(OUT, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  // The tests' own adapters left out: on Example Bank's site they would add 13 of their own.
  const world = await suite(name, { testAdapters: false });
  const ilconto = await fakeIlConto();
  world.sites.state.loopback.add(ilconto.port);
  const examples = serve(world);
  for (const ex of examples) await signedIn(world, ex);
  const pages = world.sites.state.pages;
  pages.set(TEST_BOOTSTRAP, rdap({ version: '1.0', services: [[['example', 'test'], [REGISTRY]]] }, 'application/json'));
  pages.set(`${REGISTRY}domain/broker.example`, rdap({
    objectClassName: 'domain', ldhName: 'BROKER.EXAMPLE',
    entities: [{ objectClassName: 'entity', roles: ['registrant'], vcardArray: card([['fn', {}, 'text', 'Domain Administrator'], ['org', {}, 'text', 'Example Broker Ltd']]) }],
    events: [{ eventAction: 'registration', eventDate: '2001-02-03T04:05:06Z' }],
  }));
  const { browser } = world;
  const results = { browser: name, surfaces: [], tasks: [], messages: [] };
  const [bank, broker, store] = examples;
  const text = (page, sel) => browser.evaluate(page, `(() => { const n = document.querySelector(${JSON.stringify(sel)}); return n ? n.innerText.trim().replace(/\\s+/g, ' ') : null; })()`);
  const tabId = async (url) => (await browser.send({ ilcontoTest: 'tabs' })).value.filter((t) => t.url === url).sort((a, b) => b.id - a.id)[0].id;
  const surface = async (page, label, [w, h], opts = {}) => {
    for (const theme of ['light', 'dark']) {
      results.surfaces.push(await audit(browser, page, { name: `${label}-${theme}`, dir, width: w, height: h, theme, tabs: theme === 'light' ? 30 : 0, ...opts }));
    }
  };
  /** The top of the first of `sels` on `page`, in CSS pixels from the page's top (null: none there). */
  const topOf = (page, sels) => browser.evaluate(page, `(() => { for (const s of ${JSON.stringify(sels)}) { const n = document.querySelector(s); if (n && n.checkVisibility()) return Math.round(n.getBoundingClientRect().top + window.scrollY); } return null; })()`);
  /** The side panel's home, as a person goes back to it ("All sources", a click, when a screen shows). */
  const toHome = async (h, page) => {
    if (await browser.evaluate(page, "document.getElementById('be-home').hidden")) await h.click(page, '#be-back');
  };
  /**
   * Settings, opened from the panel `page` by its control `sel` (a person's click), at its part
   * `part`, in a tab of its own: that tab, once its page is drawn.
   */
  const settingsFrom = async (h, page, sel, part) => {
    await h.click(page, sel);
    const tab = await until(() => browser.find(`runner/settings.html#${part}`));
    if (!tab) throw new Error(`${sel} opened no Settings at #${part}`);
    await browser.viewport(tab, ...PAGE);
    await until(() => browser.evaluate(tab, "Boolean(globalThis.IlContoSettings) && document.getElementById('be-to-files-label').textContent.length > 0"));
    await browser.evaluate(tab, 'IlContoSettings.ready.then(() => true)');
    return tab;
  };
  /**
   * Back on the panel `page`, Settings' tab `tab` closed (as a person goes back to the panel).
   * The panel stays on the screen it was on (sidepanel/panel.js: a page it opened, closed); the
   * tabs' events settle first.
   */
  const leaveSettings = async (tab, page) => {
    await browser.closeTab(tab);
    await browser.front(page);
    await sleep(800);
  };
  /** Whether the panel `page` shows source (or site) `k`'s screen. */
  const onScreen = (page, k) => browser.evaluate(page, `IlContoPanelScreens.current === ${JSON.stringify(k)} && !document.getElementById('be-source').hidden`);
  /**
   * Where Export all sends set to `to` ('files' or 'ilconto'), in Settings › Updating, from the
   * "Change" beside where it goes (the screen's, else the home's); nothing opened when it
   * already sends there.
   */
  const boxes = async (h, page, to) => {
    const now = await browser.evaluate(page, 'IlContoExportPage.chosen()');
    if (now.ilconto === (to === 'ilconto') && now.files === (to === 'files')) return;
    const fromScreen = await browser.evaluate(page, "(() => { const b = document.getElementById('be-screen-change'); return Boolean(b && b.checkVisibility()); })()");
    const settings = await settingsFrom(h, page, fromScreen ? '#be-screen-change' : '#be-ex-change', 'updating');
    const want = { 'be-to-ilconto': to === 'ilconto', 'be-to-files': to === 'files' };
    for (const [id, on] of Object.entries(want)) if ((await browser.evaluate(settings, `document.getElementById('${id}').checked`)) !== on) await h.click(settings, `#${id}`);
    await leaveSettings(settings, page);
  };
  /** Source `k`'s screen, from its line on the home, as a person opens it (nothing when it shows already). */
  const openSource = async (h, page, k) => {
    if (await onScreen(page, k)) return;
    await toHome(h, page);
    await h.click(page, `#be-home-list .be-home-source[data-key="${k}"]`);
  };
  /** One source exported from its screen to `to`: its screen, where it sends (Settings), its Export. */
  const exportSource = async (h, page, k, to) => {
    await openSource(h, page, k);
    await boxes(h, page, to);
    await h.click(page, '#be-screen-go');
  };
  /** A task: `fn(hands)` done, its counts and time kept with `notes`. */
  const task = async (id, title, surfaceName, fn) => {
    const hands = person(browser);
    const started = Date.now();
    let error = null;
    let notes = [];
    try {
      notes = (await fn(hands)) || [];
    } catch (e) {
      error = String(e && e.message);
    }
    const r = { id, title, surface: surfaceName, ...hands.count, seconds: Math.round((Date.now() - started) / 100) / 10, error, notes };
    results.tasks.push(r);
    console.log(`${name} ${id} ${title}: ${JSON.stringify(r)}`);
    return r;
  };
  /** The popup, on `tab` (as the toolbar button opens it over that tab). */
  const popupOn = async (url) => {
    const popup = await browser.page('runner/popup.html');
    await browser.viewport(popup, ...POPUP);
    if (url) await browser.evaluate(popup, `IlContoPopup.show({ id: ${await tabId(url)}, windowId: 0 }).then(() => true)`);
    return popup;
  };
  /** The popup's pause, unfolded ("Pause..."), as a person opens it. */
  const pauseOpen = async (h, popup) => {
    if (!(await browser.evaluate(popup, "document.getElementById('be-pause-more').open"))) await h.click(popup, '#be-pause-more-title');
  };
  /** The side panel beside `tab`: opened in its window, following the tab at the front. */
  const panelBeside = async (tab) => {
    const panel = await browser.page('sidepanel/panel.html');
    await browser.viewport(panel, ...PANEL);
    if (tab) {
      await browser.front(tab);
      await sleep(600);
      await browser.front(panel);
    }
    await sleep(400);
    return panel;
  };

  // The site the person is on: the broker's (only its example adapter serves it, where the
  // test build's own test adapters share bank.example with Example Bank).
  const site = broker;
  const bankTab = await browser.open(site.setup.page.url);
  const bankUrl = site.setup.page.url;
  const SITE = `bundled:${site.manifest.id}`;
  /** The panel beside the site's tab again (opening another tab moved the panel to it): the site's screen. */
  const beside = async (panel) => {
    await browser.front(bankTab);
    await sleep(500);
    await browser.front(panel);
    await until(() => browser.evaluate(panel, `IlContoPanelScreens.current === ${JSON.stringify(SITE)} && !document.getElementById('be-source').hidden`), 5000);
  };
  /**
   * Where the person goes in the side panel (the redesign of 2026-12-19): 'site', the screen of
   * the site they are on (its line on the home once it is a source, when another screen shows);
   * 'sources', the home; 'network', the site's screen's history, opened.
   */
  const show = async (h, page, v) => {
    if (v === 'sources') return toHome(h, page);
    if (!(await onScreen(page, SITE))) {
      const line = await browser.evaluate(page, `Boolean(document.querySelector('#be-home-list .be-home-source[data-key="${SITE}"]'))`);
      if (line) await openSource(h, page, SITE);
      else await beside(page);
    }
    if (v === 'network' && !(await browser.evaluate(page, "document.getElementById('be-history').open"))) await h.click(page, '#be-history > summary');
    return undefined;
  };
  /** The folds around `sel` opened by their summaries, outermost first, as a person opens them. */
  const unfold = async (h, page, sel) => {
    for (let i = 0; i < 5; i += 1) {
      const closed = await browser.evaluate(page, `(() => {
        const n = document.querySelector(${JSON.stringify(sel)});
        const folds = [];
        for (let d = n && n.parentElement; d; d = d.parentElement) if (d.tagName === 'DETAILS' && !d.open) folds.unshift(d);
        if (folds.length === 0) return false;
        document.querySelectorAll('[data-ux="fold"]').forEach((x) => x.removeAttribute('data-ux'));
        folds[0].querySelector(':scope > summary').setAttribute('data-ux', 'fold');
        return true;
      })()`);
      if (!closed) return;
      await h.click(page, '[data-ux="fold"]');
    }
  };

  // Fresh: nothing connected, no sources, no run.
  {
    const panel = await panelBeside(bankTab);
    await surface(panel, 'panel-fresh', PANEL);
    await surface(panel, 'panel-fresh-320', NARROW, { tabs: 0 });
    const popup = await popupOn(bankUrl);
    await surface(popup, 'popup-fresh', POPUP);
    // (One popup at a time: Firefox finds an extension page by its address.)
    await browser.closeTab(popup);
    const off = await browser.open('https://driver.example/');
    const popupOff = await popupOn('https://driver.example/');
    await surface(popupOff, 'popup-unsupported', POPUP, { tabs: 0 });
    results.messages.push({ where: 'popup, unsupported page', text: await text(popupOff, '#be-popup-off') });
    await browser.closeTab(popupOff);
    await browser.closeTab(off);
    for (const [file, label] of [['runner/settings.html', 'settings-fresh'], ['runner/adapters.html', 'adapters'], [`runner/adapter-details.html?id=${bank.manifest.id}`, 'details-bank-fresh'], ['runner/catalogue.html', 'catalogue']]) {
      const page = await browser.page(file);
      await sleep(600);
      await surface(page, label, PAGE);
      if (label === 'details-bank-fresh') await surface(page, 'details-bank-320', NARROW, { tabs: 0 });
      if (label === 'settings-fresh') await surface(page, 'settings-fresh-320', NARROW, { tabs: 0 });
      await browser.closeTab(page);
    }

    // T1: connect to Il Conto from the panel's chip: Settings › Your Il Conto (the address typed, Connect, the code approved there).
    await task('T1', 'Connect to Il Conto (pairing)', 'Settings', async (h) => {
      const settings = await settingsFrom(h, panel, '#be-ic-chip', 'ilconto');
      const at = await topOf(settings, ['#be-ic-url']);
      await h.type(settings, '#be-ic-url', ilconto.url);
      await h.click(settings, '#be-ic-go');
      const code = await until(() => text(settings, '#be-ic-code'));
      await sleep(300);
      await surface(settings, 'settings-pairing', PAGE, { tabs: 0 });
      // Connect opened the approval page in a tab: the person approves there (one click on Il Conto, counted).
      await ilconto.approve(code);
      h.count.clicks += 1;
      await browser.front(settings);
      const done = await until(async () => /^Connected/.test((await text(settings, '#be-ic-state')) || ''), 30000);
      const approval = await browser.find(`${ilconto.url}/`);
      if (approval) await browser.closeTab(approval);
      const state = await text(settings, '#be-ic-state');
      await leaveSettings(settings, panel);
      const chip = await until(async () => /^Connected$/.test((await text(panel, '#be-ic-chip')) || '') && text(panel, '#be-ic-chip'), 10000);
      return [`code ${code}`, done ? 'connected' : 'never connected', `state: ${state}`, `the panel's chip: ${chip}`, `its address field ${at} px down Settings`];
    });

    // T5: add the site you're on as a source, from its screen ("Add and export": it runs now too), then the other two by the form.
    await task('T5', 'Add the site you are on as a source (Add and export)', 'side panel', async (h) => {
      await show(h, panel, 'site');
      const before = await browser.evaluate(panel, STARTED);
      await h.click(panel, '#be-screen-go');
      const end = await ended(browser, panel, before);
      return [`progress: ${end}`, `screen: ${await text(panel, '#be-now')}`];
    });
    await task('T5b', 'Add sources by the checklist (not on their sites, ADR-1350)', 'Settings', async (h) => {
      const notes = [];
      await show(h, panel, 'sources');
      // The panel's "Add sources": Settings › Sources, Add sources open.
      const settings = await settingsFrom(h, panel, '#be-home-add', 'add');
      await until(() => browser.evaluate(settings, "document.getElementById('be-add').open && document.querySelectorAll('#be-add-list li').length > 0"));
      for (const ex of [bank, store]) {
        // Found by its name in the search (its group may be folded).
        await h.type(settings, '#be-add-search', ex.manifest.name);
        const row = `#be-add-list li[data-key="bundled:${ex.manifest.id}"]`;
        if (!(await browser.evaluate(settings, `document.querySelector('${row} input[type="checkbox"]').checked`))) await h.click(settings, `${row} input[type="checkbox"]`);
        await h.type(settings, `${row} input[type="url"]`, ex.setup.page.url);
      }
      await h.type(settings, '#be-add-search', '');
      notes.push(`ticked: ${await browser.evaluate(settings, "document.getElementById('be-src-add').textContent")}`);
      await h.click(settings, '#be-src-add');
      notes.push(`said: ${await until(() => text(settings, '#be-status'))}`);
      await surface(settings, 'settings-with-sources', PAGE, { tabs: 0 });
      await leaveSettings(settings, panel);
      notes.push(`sources on the panel's home: ${await until(() => browser.evaluate(panel, "document.getElementById('be-home-list').children.length >= 3 && document.getElementById('be-home-list').children.length"), 10000)}`);
      return notes;
    });
    await surface(panel, 'panel-home', PANEL);
    await surface(panel, 'panel-home-320', NARROW, { tabs: 0 });

    // T3: export the site you're on, to Il Conto: its screen, where it sends (Settings › Updating, when it sends elsewhere), its Export.
    await task('T3', 'Export the site you are on, to Il Conto', 'side panel', async (h) => {
      await show(h, panel, 'site');
      await boxes(h, panel, 'ilconto');
      const before = await browser.evaluate(panel, STARTED);
      await h.click(panel, '#be-screen-go');
      const end = await ended(browser, panel, before);
      return [`progress: ${end}`];
    });
    await surface(panel, 'panel-exported', PANEL);
    await surface(panel, 'panel-exported-320', NARROW, { tabs: 0 });
    // T6: what the site's last run contacted and blocked, and who owns a domain (its screen's history), after T3's run.
    await task('T6', 'See what a run contacted and blocked, and who owns a domain', 'side panel', async (h) => {
      await show(h, panel, 'network');
      const summary = await text(panel, '#be-history-network');
      const ask = '#be-history-network [data-focus$=" broker.example ask"]';
      if (!(await until(() => browser.evaluate(panel, `Boolean(document.querySelector(${JSON.stringify(ask)}))`), 5000))) throw new Error(`no lookup for broker.example in: ${(summary || '').slice(0, 200)}`);
      await unfold(h, panel, ask);
      await h.click(panel, ask);
      const yes = '#be-history-network [data-focus$=" broker.example yes"]';
      if (await until(() => browser.evaluate(panel, `Boolean(document.querySelector(${JSON.stringify(yes)}))`), 3000)) await h.click(panel, yes);
      const owner = await until(() => browser.evaluate(panel, `(() => { const b = document.querySelector(${JSON.stringify(ask)}); const s = b && b.parentElement.querySelector('.be-owner-said'); return s && /Example Broker Ltd|couldn/.test(s.innerText) ? s.innerText.replace(/\\s+/g, ' ') : null; })()`), 10000);
      await surface(panel, 'panel-domains-owner', PANEL, { tabs: 0 });
      return [`network: ${(summary || '').slice(0, 300)}`, `owner: ${owner}`];
    });
    // T4: Export all, to Il Conto (where it sends since connecting).
    await task('T4', 'Export all (to Il Conto)', 'side panel', async (h) => {
      await boxes(h, panel, 'ilconto');
      // Export all is the home's: from the site's screen T3 left, "All sources" first.
      await toHome(h, panel);
      const before = await browser.evaluate(panel, STARTED);
      await h.click(panel, '#be-export-all');
      const end = await ended(browser, panel, before, 90000);
      return [`progress: ${end}`];
    });
    await surface(panel, 'panel-updated', PANEL);

    await browser.closeTab(panel);
  }

  // T2: pause on the site for an hour, then resume; pause everywhere until resumed, then resume.
  {
    // Connected, over a page it doesn't run on: how the sources stand, and "Open the panel".
    const off = await browser.open('https://driver.example/');
    const popupOff = await popupOn('https://driver.example/');
    await surface(popupOff, 'popup-unsupported-connected', POPUP, { tabs: 0 });
    results.messages.push({ where: 'popup, unsupported page, connected', text: await text(popupOff, '#be-popup-off') });
    await browser.closeTab(popupOff);
    await browser.closeTab(off);
    const popup = await popupOn(bankUrl);
    await surface(popup, 'popup-after-run', POPUP);
    results.messages.push({ where: `popup on ${site.manifest.name}, its last run`, text: await text(popup, '#be-popup-site') });
    await task('T2', 'Pause on the site for 1 hour, then resume', 'popup', async (h) => {
      await pauseOpen(h, popup);
      await h.type(popup, '#be-until', 'hour');
      await h.click(popup, '#be-pause-site');
      const paused = await until(async () => { const t = await text(popup, '#be-pause-state'); return /^Paused on/.test(t || '') ? t : null; });
      await surface(popup, 'popup-paused-site', POPUP, { tabs: 0 });
      await h.click(popup, '#be-resume');
      const resumed = await until(async () => { const t = await text(popup, '#be-pause-state'); return /^The extension runs on/.test(t || '') ? t : null; });
      return [`paused: ${paused}`, `resumed: ${resumed}`];
    });
    await task('T2b', 'Pause everywhere until resumed, then resume', 'popup', async (h) => {
      await pauseOpen(h, popup);
      await h.type(popup, '#be-until', 'resume');
      await h.click(popup, '#be-pause-all');
      const paused = await until(async () => { const t = await text(popup, '#be-pause-state'); return /^Paused everywhere/.test(t || '') ? t : null; });
      await surface(popup, 'popup-paused-everywhere', POPUP, { tabs: 0 });
      await h.click(popup, '#be-resume');
      const resumed = await until(async () => { const t = await text(popup, '#be-pause-state'); return /^The extension runs on/.test(t || '') ? t : null; });
      return [`paused: ${paused}`, `resumed: ${resumed}`];
    });
    // T2k: the same pause by keyboard only, from the popup's first focus.
    await task('T2k', 'Pause on the site by keyboard only, then resume', 'popup', async (h) => {
      // The popup opened again: the keyboard starts at its top.
      await browser.reload(popup);
      await browser.evaluate(popup, `IlContoPopup.show({ id: ${await tabId(bankUrl)}, windowId: 0 }).then(() => true)`);
      await sleep(500);
      await browser.front(popup);
      let at = null;
      const order = [];
      for (let i = 0; i < 40 && at !== 'be-pause-site'; i += 1) {
        await h.key(popup, 'Tab');
        at = await browser.evaluate(popup, 'document.activeElement && document.activeElement.id');
        order.push(at || await browser.evaluate(popup, "document.activeElement.textContent.trim().slice(0, 30)"));
        // "Pause..." folds the controls: Enter opens it.
        if (at === 'be-pause-more-title' && !(await browser.evaluate(popup, "document.getElementById('be-pause-more').open"))) await h.key(popup, 'Enter');
      }
      await h.key(popup, 'Enter');
      const paused = await until(async () => /^Paused on/.test((await text(popup, '#be-pause-state')) || ''));
      const focusAfter = await browser.evaluate(popup, 'document.activeElement && (document.activeElement.id || document.activeElement.tagName)');
      let tabsToResume = 0;
      for (let i = 0; i < 30 && (await browser.evaluate(popup, 'document.activeElement && document.activeElement.id')) !== 'be-resume'; i += 1) {
        await h.key(popup, 'Tab');
        tabsToResume += 1;
      }
      await h.key(popup, 'Enter');
      const resumed = await until(async () => /^The extension runs on/.test((await text(popup, '#be-pause-state')) || ''));
      return [`order: ${order.join(' > ')}`, `paused: ${Boolean(paused)}`, `focus after pausing: ${focusAfter}`, `Tabs from there to Resume: ${tabsToResume}`, `resumed: ${Boolean(resumed)}`];
    });

    // T7: read an adapter's details: the popup has none (the redesign of 2026-12-19), so from the
    // side panel it opens, on the site's screen.
    await task('T7', "Read an adapter's details (what it does, its domains)", 'side panel', async (h) => {
      await h.click(popup, '#be-open-panel');
      const panel = await panelBeside(bankTab);
      await beside(panel);
      await unfold(h, panel, '#be-site-details a, #be-site-details button');
      await h.click(panel, '#be-site-details a, #be-site-details button');
      await browser.closeTab(panel);
      const details = await until(() => browser.find('adapter-details.html?id='));
      await until(() => text(details, '#be-hosts'));
      await browser.viewport(details, ...PAGE);
      const notes = [`hosts: ${await text(details, '#be-hosts')}`, `what it does: ${await text(details, '#be-details > section:first-of-type')}`,
        `what it reaches at ${await topOf(details, ['#be-summary-reads', '#be-hosts'])} px, its last run at ${await topOf(details, ['#be-summary-run', '#be-activity-host'])} px, its code at ${await topOf(details, ['#be-code-fold', '#be-code'])} px (a screen is ${PAGE[1]} px)`];
      await surface(details, 'details-broker-after-run', PAGE);
      await browser.closeTab(details);
      return notes;
    });

    // T8: approve an adapter update that adds a domain (a local adapter), from the side panel's ⚙: Settings › For developers, the site scripts page.
    await task('T8', 'Approve an adapter update that adds a domain', 'adapters page', async (h) => {
      const manifest = { ...store.manifest, id: 'local.example-store', name: 'Example Store (local)' };
      const source = fs.readFileSync(path.join(store.dir, 'adapter.js'), 'utf8');
      await browser.send({ ilcontoTest: 'install', manifest, source });
      if (name === 'chromium') await browser.allowUserScripts();
      await h.click(popup, '#be-open-panel');
      const panel = await panelBeside(null);
      await h.click(panel, '#be-settings');
      const settings = await until(() => browser.find('runner/settings.html'));
      await until(() => browser.evaluate(settings, "Boolean(document.querySelector('#developers a[href=\"adapters.html\"]'))"));
      await h.click(settings, '#developers a[href="adapters.html"]');
      await browser.closeTab(panel);
      const adapters = await until(() => browser.find('runner/adapters.html'));
      await until(() => browser.evaluate(adapters, "document.getElementById('be-list').children.length > 0"));
      const wider = { ...manifest, version: '1.1.0', hosts: [...manifest.hosts, 'cdn.store.example'] };
      // Choosing the two files in the file picker: one field.
      await browser.evaluate(adapters, `IlContoAdaptersPage.pick([new File([${JSON.stringify(JSON.stringify(wider))}], 'adapter.json'), new File([${JSON.stringify(source)}], 'adapter.js')]).then(() => true)`);
      h.count.fields += 1;
      const lines = await text(adapters, '#be-approve-lines');
      await surface(adapters, 'adapters-update-approval', PAGE, { tabs: 0 });
      await h.click(adapters, '#be-add');
      const status = await until(async () => /Updated/.test((await text(adapters, '#be-add-status')) || '') && text(adapters, '#be-add-status'));
      await surface(adapters, 'adapters-with-local', PAGE);
      await browser.closeTab(adapters);
      return [`approval: ${lines}`, `status: ${status}`];
    });

    // T11: a catalogue update that asks for more waits for approval: seen and approved from the side
    // panel the popup opens (the popup, about its tab, says nothing of it but the badge).
    // Set up as a person did before: a signed repository added, its Example Bank added, then a
    // version 1.1.0 reaching one more domain published and the repository refreshed.
    {
      const BASE = 'https://catalogue.example/adapters/';
      const keys = minisignKeys();
      const id = 'catalogue.example-bank';
      const pack = (manifest = {}) => adapterPack('example-bank', { manifest: { id, ...manifest } });
      const publish = (packs) => {
        for (const [url, body] of repositoryFiles(BASE, keys, packs).files) world.sites.state.pages.set(url, { status: 200, type: 'application/json', body });
      };
      publish([pack()]);
      // The repository in Settings › Catalogue; its Example Bank added from the developer page.
      const repos = await browser.page('runner/settings.html#catalogue');
      await until(() => browser.evaluate(repos, "Boolean(globalThis.IlContoCataloguePage) && document.getElementById('be-repos-empty') !== null"));
      await browser.evaluate(repos, `(async () => {
        document.getElementById('be-repo-name').value = 'Example adapters';
        document.getElementById('be-repo-url').value = ${JSON.stringify(BASE)};
        document.getElementById('be-repo-key').value = ${JSON.stringify(keys.publicKey)};
        await IlContoCataloguePage.addRepository();
        return true;
      })()`);
      const cat = await browser.page('runner/catalogue.html');
      await until(() => browser.evaluate(cat, `Boolean(document.querySelector('[data-id="${id}"]'))`));
      await browser.evaluate(cat, `(async () => {
        await IlContoCataloguePage.review({ repository: { id: document.querySelector('[data-id="${id}"]').dataset.repository }, id: '${id}' });
        await IlContoCataloguePage.approve();
        return true;
      })()`);
      await browser.closeTab(cat);
      publish([pack({ version: '1.1.0', hosts: [...manifestOf(pack()).hosts, 'api.bank.example'] })]);
      await browser.evaluate(repos, "(async () => { document.querySelector('#be-repos li [aria-label^=\"Refresh \"]').click(); return true; })()");
      await until(() => browser.evaluate(repos, `/waits for your approval/.test(document.getElementById('be-waiting-host').innerText || '')`));
      await browser.closeTab(repos);
      await browser.reload(popup);
      await browser.evaluate(popup, `IlContoPopup.show({ id: ${await tabId(bankUrl)}, windowId: 0 }).then(() => true)`);
      await sleep(600);
      await task('T11', 'See and approve a catalogue update that waits for approval', 'side panel', async (h) => {
        const badge = await browser.send({ ilcontoTest: 'badge', tabId: await tabId(bankUrl) }).then((a) => (a && a.ok ? a.value : null), () => null);
        await surface(popup, 'popup-update-waiting', POPUP, { tabs: 0 });
        await h.click(popup, '#be-open-panel');
        const panel = await panelBeside(null);
        const said = await until(() => browser.evaluate(panel, "(() => { const n = document.getElementById('be-waiting'); return n && n.checkVisibility() ? n.innerText.replace(/\\s+/g, ' ') : null; })()"), 3000);
        let catalogue;
        if (said) {
          await h.click(panel, '#be-waiting-review');
          await browser.closeTab(panel);
          catalogue = await until(() => browser.find('runner/catalogue.html'));
        } else {
          // Nothing says one waits: the person finds it in the catalogue's entries, from the panel's ⚙ (Settings › Catalogue).
          await h.click(panel, '#be-settings');
          const settings = await until(() => browser.find('runner/settings.html'));
          await until(() => browser.evaluate(settings, "Boolean(document.querySelector('#catalogue .be-settings-more a'))"));
          await h.click(settings, '#catalogue .be-settings-more a');
          catalogue = await until(() => browser.find('runner/catalogue.html'));
          await browser.closeTab(panel);
          const review = `#be-entries [data-id="${id}"] button`;
          await until(() => browser.evaluate(catalogue, `[...document.querySelectorAll(${JSON.stringify(review)})].some((b) => /^Review the update/.test(b.textContent))`));
          await browser.evaluate(catalogue, `[...document.querySelectorAll(${JSON.stringify(review)})].find((b) => /^Review the update/.test(b.textContent)).setAttribute('data-ux', 'review'), true`);
          await h.click(catalogue, '[data-ux="review"]');
        }
        await h.click(catalogue, '#be-approve-ok');
        const status = await until(async () => /^Updated/.test((await text(catalogue, '#be-status')) || '') && text(catalogue, '#be-status'));
        await browser.closeTab(catalogue);
        return [`said in the panel: ${said || 'nothing'}`, `badge: ${JSON.stringify(badge)}`, `status: ${status}`];
      });
    }
    await browser.closeTab(popup);
  }

  // T9: errors, each said where the person is, with what to do next.
  {
    // Signed out of the bank for T9a, before the panel opens (setting it up opens a tab of the bank's, which the panel would follow).
    await signedIn(world, bank, false);
    const panel = await panelBeside(bankTab);
    await beside(panel);
    /** The export of the site's source, from its screen, where the person set, then its end. */
    const exportHere = async (h) => {
      await show(h, panel, 'site');
      const before = await browser.evaluate(panel, STARTED);
      await h.click(panel, '#be-screen-go');
      return ended(browser, panel, before);
    };
    /** A source exported from its screen, where the person set, then the export's end. */
    const runSource = async (h, ex) => {
      const before = await browser.evaluate(panel, STARTED);
      await openSource(h, panel, `bundled:${ex.manifest.id}`);
      await h.click(panel, '#be-screen-go');
      return ended(browser, panel, before);
    };
    await task('T9a', 'Recover from being signed out of a site (a source run)', 'side panel', async (h) => {
      const from = await browser.evaluate(panel, "document.getElementById('be-source').hidden ? 'home' : IlContoPanelScreens.current");
      // The run waits for the person to sign in, on the site's tab in front, and carries on once they are.
      const before = await browser.evaluate(panel, STARTED);
      await openSource(h, panel, `bundled:${bank.manifest.id}`);
      await h.click(panel, '#be-screen-go');
      const said = await until(() => browser.evaluate(panel, "(() => { const t = document.getElementById('be-screen-status').textContent.replace(/\\s+/g, ' '); return /^Now: waiting for you/.test(t) ? t : null; })()"), 30000);
      const signInTab = await until(() => browser.find('bank.example/accounts'), 20000);
      const banner = signInTab ? await until(() => browser.evaluate(signInTab, "document.querySelector('[data-ilconto-sign-in]') !== null"), 10000) : false;
      await browser.front(panel);
      await surface(panel, 'panel-signed-out', PANEL, { tabs: 0 });
      await surface(panel, 'panel-signed-out-320', NARROW, { tabs: 0 });
      const buttons = await browser.evaluate(panel, "[...document.querySelectorAll('#be-now button:not(.be-screen-others button)')].map((b) => b.getAttribute('aria-label') || b.textContent)");
      // The person signs in on that tab (synthetic): one field, the page loaded again.
      if (signInTab) {
        const { local, session } = bank.site.storage(bank.setup.page);
        await browser.evaluate(signInTab, `(() => {
          for (const [k, v] of Object.entries(${JSON.stringify(local)})) localStorage.setItem(k, v);
          for (const [k, v] of Object.entries(${JSON.stringify(session)})) sessionStorage.setItem(k, v);
          return true;
        })()`);
        h.count.fields += 1;
        await browser.reload(signInTab);
      }
      const after = await ended(browser, panel, before, 90000);
      if (signInTab && signInTab !== bankTab) await browser.closeTab(signInTab).catch(() => null);
      await signedIn(world, bank, true);
      await browser.front(panel);
      return [`said: ${said}`, `buttons: ${buttons.join(' | ')}`, `sign-in tab with its banner: ${Boolean(signInTab)}, ${Boolean(banner)}`, `after: ${after}`, `the panel showed at the start: ${from}`];
    });
    results.messages.push({ where: 'signed out (side panel)', text: results.tasks.at(-1).notes[0] });

    await task('T9b', 'Understand a site that changed (a source run)', 'side panel', async (h) => {
      const before = world.sites.state.site;
      const changed = bank.site.changes().find((c) => /renamed-class/.test(c));
      world.sites.state.site = new Sites(before.sites.map((s) => (s === bank.site ? s.withChange(changed) : s)));
      const said = await runSource(h, bank);
      await surface(panel, 'panel-site-changed', PANEL, { tabs: 0 });
      world.sites.state.site = before;
      return [`variant ${changed}`, `said: ${said}`];
    });
    results.messages.push({ where: 'site changed (side panel)', text: results.tasks.at(-1).notes.at(-1) });

    await task('T9c', 'Recover from Il Conto not answering', 'side panel', async (h) => {
      const port = ilconto.port;
      await ilconto.close();
      await boxes(h, panel, 'ilconto');
      const said = await exportHere(h);
      await surface(panel, 'panel-ilconto-down', PANEL, { tabs: 0 });
      return [`port ${port}`, `said: ${said}`, `status: ${await text(panel, '#be-screen-status')}`];
    });
    results.messages.push({ where: 'Il Conto unreachable (side panel)', text: results.tasks.at(-1).notes.slice(1).join(' / ') });

    // An Il Conto too old: one from before the version's list of capabilities (a fresh stand-in, connected again).
    const older = await fakeIlConto();
    world.sites.state.loopback.add(older.port);
    older.capabilities = null;
    await task('T9d', 'Export to an Il Conto too old for the extension', 'side panel', async (h) => {
      // Disconnected and connected again, in Settings › Your Il Conto (from the chip, on every screen).
      const settings = await settingsFrom(h, panel, '#be-ic-chip', 'ilconto');
      await h.click(settings, '#be-ic-disconnect');
      await h.type(settings, '#be-ic-url', older.url);
      await h.click(settings, '#be-ic-go');
      const code = await until(() => text(settings, '#be-ic-code'));
      await older.approve(code);
      h.count.clicks += 1;
      await browser.front(settings);
      await until(async () => /^Connected/.test((await text(settings, '#be-ic-state')) || ''), 30000);
      const approval = await browser.find(`${older.url}/`);
      if (approval) await browser.closeTab(approval);
      await leaveSettings(settings, panel);
      await boxes(h, panel, 'ilconto');
      const said = await exportHere(h);
      return [`said: ${said}`, `status: ${await text(panel, '#be-screen-status')}`];
    });
    results.messages.push({ where: 'Il Conto too old (side panel)', text: results.tasks.at(-1).notes.join(' / ') });

    // As files: after the tasks that send where the person set (Il Conto), the site's and another source.
    await task('T3b', 'Export the site you are on, as files', 'side panel', async (h) => {
      await show(h, panel, 'site');
      await boxes(h, panel, 'files');
      const before = await browser.evaluate(panel, STARTED);
      await h.click(panel, '#be-screen-go');
      const end = await ended(browser, panel, before);
      return [`progress: ${end}`];
    });

    // T12: one source exported as files, from its screen (Settings › Updating sends there since T3b).
    await task('T12', 'Export one source as files (its screen\'s Export)', 'side panel', async (h) => {
      const before = await browser.evaluate(panel, STARTED);
      await exportSource(h, panel, `bundled:${bank.manifest.id}`, 'files');
      const end = await ended(browser, panel, before);
      await surface(panel, 'panel-source-screen', PANEL, { tabs: 0 });
      return [`progress: ${end}`];
    });

    // T10: find and undo: a source removed by mistake, put back.
    await task('T10', 'Undo removing a source', 'Settings', async (h) => {
      await show(h, panel, 'sources');
      // Remove is in Settings › Sources, from its screen's "Remove and the rest".
      await openSource(h, panel, SITE);
      const settings = await settingsFrom(h, panel, '#be-screen-manage', 'sources');
      const remove = `#be-src-list li[data-key="${SITE}"] .be-destructive`;
      await until(() => browser.evaluate(settings, `Boolean(document.querySelector('${remove}'))`));
      const removed = await text(settings, remove);
      await h.click(settings, remove);
      await sleep(500);
      const undo = await browser.evaluate(settings, "[...document.querySelectorAll('button')].filter((b) => /undo|restore|put back/i.test(b.textContent) && b.checkVisibility()).map((b) => b.textContent)");
      if (undo.length > 0) {
        await browser.evaluate(settings, "[...document.querySelectorAll('button')].find((b) => /undo|restore|put back/i.test(b.textContent) && b.checkVisibility()).setAttribute('data-ux', 'undo'), true");
        await h.click(settings, '[data-ux="undo"]');
      } else {
        // Added again by hand: ticked in "Add sources", its page typed.
        if (!(await browser.evaluate(settings, "document.getElementById('be-add').open"))) await h.click(settings, '#be-add-title');
        await h.type(settings, '#be-add-search', site.manifest.name);
        const add = `#be-add-list li[data-key="bundled:${site.manifest.id}"]`;
        await until(() => browser.evaluate(settings, `Boolean(document.querySelector('${add}'))`));
        if (!(await browser.evaluate(settings, `document.querySelector('${add} input[type="checkbox"]').checked`))) await h.click(settings, `${add} input[type="checkbox"]`);
        await h.type(settings, `${add} input[type="url"]`, site.setup.page.url);
        await h.click(settings, '#be-src-add');
      }
      await sleep(400);
      await leaveSettings(settings, panel);
      await toHome(h, panel);
      const back = await until(() => text(panel, `#be-home-list .be-home-source[data-key="${SITE}"]`), 10000);
      return [`removed with: ${removed}`, `undo offered: ${undo.join(', ') || 'none'}`, `its last run kept: ${back && !/Not run yet/.test(back) ? 'yes' : 'no'}`];
    });
    await browser.closeTab(panel);
    await task('T9e', 'Recover from a stale build (rebuilt, not reloaded)', 'side panel', async () => {
      const file = path.join(name === 'chromium' ? world.built.chrome : world.built.firefox, 'build-info.json');
      const kept = fs.readFileSync(file, 'utf8');
      const info = JSON.parse(kept);
      fs.writeFileSync(file, JSON.stringify({ ...info, id: `${info.id}-rebuilt` }));
      const fresh = await panelBeside(bankTab);
      const shown = await until(() => browser.evaluate(fresh, "!document.getElementById('be-stale').hidden && document.getElementById('be-stale').innerText"), 5000);
      await surface(fresh, 'panel-stale', PANEL, { tabs: 0 });
      const popup = await popupOn(bankUrl);
      const inPopup = await browser.evaluate(popup, "(() => { const n = document.getElementById('be-stale'); return n !== null && !n.hidden; })()");
      await browser.closeTab(popup);
      fs.writeFileSync(file, kept);
      await browser.closeTab(fresh);
      return [`panel: ${shown}`, `popup says stale: ${inPopup ? 'yes' : 'no'}`];
    });
    results.messages.push({ where: 'stale build', text: results.tasks.at(-1).notes.join(' / ') });

    await older.close();
  }

  await browser.closeTab(bankTab);
  await world.close();
  // The states no task passes through, in a world of their own.
  const extra = await states(name, dir);
  results.surfaces.push(...extra.surfaces);
  results.messages.push(...extra.notes.map((said) => ({ where: 'states (states.mjs)', text: said })));
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(results, null, 2));
  return results;
}

for (const name of BROWSERS) {
  await measure(name);
}
// The sites' example adapters' names, for the report.
fs.writeFileSync(path.join(OUT, 'examples.json'), JSON.stringify(['example-bank', 'example-broker', 'example-store'].map((e) => example(e).manifest.name)));
