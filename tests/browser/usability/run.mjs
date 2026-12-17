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

/** The end of an export the person just started on `page`: its progress, once it differs from `before` and nothing runs. */
async function ended(browser, page, before, ms = 60000) {
  await sleep(300);
  return until(async () => {
    const t = await browser.evaluate(page, "(() => { const n = document.getElementById('be-results'); return n ? n.innerText.trim().replace(/\\s+/g, ' ') : null; })()");
    const idle = await browser.evaluate(page, "!document.getElementById('be-export-all').disabled");
    return idle && t && t !== before && /Done/.test(t) ? t : null;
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
  /**
   * A source's own "Run" in row `row`: pressed, then, where the row's Run
   * asks where it sends (design D), the destination `to` chosen in its menu.
   * Answers whether it asked.
   */
  const runRow = async (h, page, row, to) => {
    await show(h, page, 'sources');
    await h.click(page, `${row} .be-source-run`);
    const choice = `${row} .be-run-menu [data-to="${to}"]`;
    const asked = await until(() => browser.evaluate(page, `(() => { const n = document.querySelector(${JSON.stringify(choice)}); return Boolean(n && n.checkVisibility()); })()`), 1500);
    if (asked) await h.click(page, choice);
    return Boolean(asked);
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
    if (url) await browser.evaluate(popup, `IlContoPopup.show({ id: ${await tabId(url)}, windowId: 0 }).then(() => IlContoPopupBrowsing.show(${await tabId(url)})).then(() => true)`);
    return popup;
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
  const HERE = `#be-here-list li[data-key="bundled:${site.manifest.id}"]`;
  /** The panel beside the site's tab again (opening another tab moved the panel to it). */
  const beside = async (panel) => {
    await browser.front(bankTab);
    await sleep(500);
    await browser.front(panel);
    await until(() => browser.evaluate(panel, `Boolean(document.querySelector(${JSON.stringify(HERE)}))`), 5000);
  };
  /** The side panel's view `v` ('site', 'sources' or 'network'), picked by its tab as a person does (a click, when not shown). */
  const show = async (h, page, v) => {
    const tab = `#be-view-${v}-tab`;
    const shown = () => browser.evaluate(page, `(() => { const t = document.querySelector(${JSON.stringify(tab)}); return !t || t.getAttribute('aria-selected') === 'true'; })()`);
    if (await shown()) return;
    await h.click(page, tab);
    // The panel here is a tab, so bringing it to the front is a tab change it may answer by choosing
    // its view again, after the click: picked again then (not the person's doing, not counted).
    for (let i = 0; i < 5; i += 1) {
      await sleep(300);
      if (await shown()) return;
      await browser.click(page, tab);
    }
  };
  /** The button in `scope` named `label` (a row's actions have no ids), once there: its selector. */
  const byText = async (page, scope, label) => {
    const found = await until(() => browser.evaluate(page, `(() => {
      const b = [...document.querySelectorAll(${JSON.stringify(`${scope} button`)})].find((x) => x.textContent.trim() === ${JSON.stringify(label)} && x.checkVisibility());
      if (b) b.setAttribute('data-ux', ${JSON.stringify(label)});
      return Boolean(b);
    })()`), 5000);
    if (!found) throw new Error(`no "${label}" in ${scope}`);
    return `${scope} button[data-ux=${JSON.stringify(label)}]`;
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
    results.messages.push({ where: 'popup, unsupported page', text: await text(popupOff, '#be-pause') });
    await browser.closeTab(popupOff);
    await browser.closeTab(off);
    for (const [file, label] of [['runner/export.html', 'export-fresh'], ['runner/adapters.html', 'adapters'], [`runner/adapter-details.html?id=${bank.manifest.id}`, 'details-bank-fresh'], ['runner/catalogue.html', 'catalogue']]) {
      const page = await browser.page(file);
      await sleep(600);
      await surface(page, label, PAGE);
      if (label === 'details-bank-fresh') await surface(page, 'details-bank-320', NARROW, { tabs: 0 });
      await browser.closeTab(page);
    }

    // T1: connect to Il Conto from the side panel (the address typed, Connect, the code approved there).
    await task('T1', 'Connect to Il Conto (pairing)', 'side panel', async (h) => {
      const at = await topOf(panel, ['#be-ic-url']);
      await h.type(panel, '#be-ic-url', ilconto.url);
      await h.click(panel, '#be-ic-go');
      const code = await until(() => text(panel, '#be-ic-code'));
      await sleep(300);
      await surface(panel, 'panel-pairing', PANEL, { tabs: 0 });
      // Connect opened the approval page in a tab: the person approves there (one click on Il Conto, counted).
      await ilconto.approve(code);
      h.count.clicks += 1;
      await browser.front(panel);
      const done = await until(async () => /^Connected/.test((await text(panel, '#be-ic-state')) || ''), 30000);
      const approval = await browser.find(`${ilconto.url}/`);
      if (approval) await browser.closeTab(approval);
      return [`code ${code}`, done ? 'connected' : 'never connected', `state: ${await text(panel, '#be-ic-state')}`, `its address field ${at} px down the panel`];
    });

    // T5: add the site you're on as a source ("On this site"), then the other two by the form.
    await task('T5', 'Add a site as a source (the one you are on)', 'side panel', async (h) => {
      await beside(panel);
      await show(h, panel, 'site');
      await h.click(panel, await byText(panel, HERE, 'Add as a source'));
      await until(async () => /one of your sources/.test((await text(panel, '#be-here-status')) || ''));
      return [await text(panel, '#be-here-status')];
    });
    await task('T5b', 'Add sources by the checklist (not on their sites, ADR-1350)', 'side panel', async (h) => {
      const notes = [];
      await show(h, panel, 'sources');
      if (!(await browser.evaluate(panel, "document.getElementById('be-add').open"))) await h.click(panel, '#be-add-title');
      await until(() => browser.evaluate(panel, "document.querySelectorAll('#be-add-list li').length > 0"));
      for (const ex of [bank, store]) {
        // Found by its name in the search (its group may be folded).
        await h.type(panel, '#be-add-search', ex.manifest.name);
        const row = `#be-add-list li[data-key="bundled:${ex.manifest.id}"]`;
        if (!(await browser.evaluate(panel, `document.querySelector('${row} input[type="checkbox"]').checked`))) await h.click(panel, `${row} input[type="checkbox"]`);
        await h.type(panel, `${row} input[type="url"]`, ex.setup.page.url);
      }
      await h.type(panel, '#be-add-search', '');
      notes.push(`ticked: ${await browser.evaluate(panel, "document.getElementById('be-src-add').textContent")}`);
      await h.click(panel, '#be-src-add');
      await sleep(400);
      notes.push(`sources: ${await browser.evaluate(panel, "document.getElementById('be-src-list').children.length")}`);
      return notes;
    });
    await surface(panel, 'panel-sources', PANEL);

    // T3: export the site you're on, to Il Conto.
    await task('T3', 'Export the site you are on, to Il Conto', 'side panel', async (h) => {
      await beside(panel);
      await show(h, panel, 'site');
      const box = '#be-here-to-ilconto';
      if (!(await browser.evaluate(panel, `document.querySelector(${JSON.stringify(box)}).checked`))) await h.click(panel, box);
      if (await browser.evaluate(panel, "document.querySelector('#be-here-to-files').checked")) await h.click(panel, '#be-here-to-files');
      const before = await text(panel, '#be-results');
      await h.click(panel, await byText(panel, HERE, 'Export now'));
      const end = await ended(browser, panel, before);
      return [`progress: ${end}`];
    });
    await surface(panel, 'panel-exported', PANEL);
    await task('T3b', 'Export the site you are on, as files', 'side panel', async (h) => {
      await beside(panel);
      await show(h, panel, 'site');
      if (await browser.evaluate(panel, "document.querySelector('#be-here-to-ilconto').checked")) await h.click(panel, '#be-here-to-ilconto');
      if (!(await browser.evaluate(panel, "document.querySelector('#be-here-to-files').checked"))) await h.click(panel, '#be-here-to-files');
      const before = await text(panel, '#be-results');
      await h.click(panel, await byText(panel, HERE, 'Export now'));
      const end = await ended(browser, panel, before);
      return [`progress: ${end}`];
    });

    // T4: Export all, to Il Conto and files.
    await task('T4', 'Export all (to Il Conto)', 'side panel', async (h) => {
      await beside(panel);
      await show(h, panel, 'sources');
      if (!(await browser.evaluate(panel, "document.getElementById('be-to-ilconto').checked"))) await h.click(panel, '#be-to-ilconto');
      if (await browser.evaluate(panel, "document.getElementById('be-to-files').checked")) await h.click(panel, '#be-to-files');
      const before = await text(panel, '#be-results');
      await h.click(panel, '#be-export-all');
      const end = await ended(browser, panel, before, 90000);
      return [`progress: ${end}`];
    });
    await surface(panel, 'panel-updated', PANEL);

    // T6: what Export all's runs contacted and blocked, and who owns a domain (the side panel's Network section).
    await task('T6', 'See what a run contacted and blocked, and who owns a domain', 'side panel', async (h) => {
      await show(h, panel, 'network');
      const summary = await text(panel, '#be-network-host');
      const ask = '#be-network-host [data-focus$=" broker.example ask"]';
      if (!(await until(() => browser.evaluate(panel, `Boolean(document.querySelector(${JSON.stringify(ask)}))`), 5000))) throw new Error(`no lookup for broker.example in: ${(summary || '').slice(0, 200)}`);
      await unfold(h, panel, ask);
      await h.click(panel, ask);
      const yes = '#be-network-host [data-focus$=" broker.example yes"]';
      if (await until(() => browser.evaluate(panel, `Boolean(document.querySelector(${JSON.stringify(yes)}))`), 3000)) await h.click(panel, yes);
      const owner = await until(() => browser.evaluate(panel, `(() => { const b = document.querySelector(${JSON.stringify(ask)}); const s = b && b.parentElement.querySelector('.be-owner-said'); return s && /Example Broker Ltd|couldn/.test(s.innerText) ? s.innerText.replace(/\\s+/g, ' ') : null; })()`), 10000);
      await surface(panel, 'panel-domains-owner', PANEL, { tabs: 0 });
      return [`network: ${(summary || '').slice(0, 300)}`, `owner: ${owner}`];
    });
    // T12: one source's own Run, as files, with Export all's boxes left on To Il Conto (T4's).
    await task('T12', "Run one source as files (its row's Run)", 'side panel', async (h) => {
      const row = `#be-src-list li[data-key="bundled:${bank.manifest.id}"]`;
      await show(h, panel, 'sources');
      const boxes = "[document.getElementById('be-to-ilconto').checked, document.getElementById('be-to-files').checked]";
      const kept = await browser.evaluate(panel, boxes);
      const before = await text(panel, '#be-results');
      // Where it sends is chosen before it runs: by its own menu (design D), else by Export all's boxes, further down.
      const menu = await browser.evaluate(panel, `Boolean(document.querySelector(${JSON.stringify(`${row} .be-run-menu`)}))`);
      if (!menu) {
        if (await browser.evaluate(panel, "document.getElementById('be-to-ilconto').checked")) await h.click(panel, '#be-to-ilconto');
        if (!(await browser.evaluate(panel, "document.getElementById('be-to-files').checked"))) await h.click(panel, '#be-to-files');
      }
      const asked = await runRow(h, panel, row, 'files');
      const end = await ended(browser, panel, before);
      // Export all's boxes as T4 left them (the next tasks' setting, not the person's).
      await browser.evaluate(panel, `(() => { const [i, f] = ${JSON.stringify(kept)}; document.getElementById('be-to-ilconto').checked = i; document.getElementById('be-to-files').checked = f; return true; })()`);
      return [`asked where before it ran: ${asked ? 'yes' : 'no'}`, `progress: ${end}`];
    });

    await browser.closeTab(panel);
  }

  // T2: pause on the site for an hour, then resume; pause everywhere until resumed, then resume.
  {
    const popup = await popupOn(bankUrl);
    await surface(popup, 'popup-after-run', POPUP);
    results.messages.push({ where: `popup on ${site.manifest.name}, its last run card`, text: await text(popup, '#be-activity-meta') });
    await task('T2', 'Pause on the site for 1 hour, then resume', 'popup', async (h) => {
      await h.type(popup, '#be-until', 'hour');
      await h.click(popup, '#be-pause-site');
      const paused = await until(async () => { const t = await text(popup, '#be-pause-state'); return /^Paused on/.test(t || '') ? t : null; });
      await surface(popup, 'popup-paused-site', POPUP, { tabs: 0 });
      await h.click(popup, '#be-resume');
      const resumed = await until(async () => { const t = await text(popup, '#be-pause-state'); return /^The extension runs on/.test(t || '') ? t : null; });
      return [`paused: ${paused}`, `resumed: ${resumed}`];
    });
    await task('T2b', 'Pause everywhere until resumed, then resume', 'popup', async (h) => {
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

    // T7: read an adapter's details from the popup: what it does and its domains.
    await task('T7', "Read an adapter's details (what it does, its domains)", 'popup', async (h) => {
      await h.click(popup, '#be-site-details a, #be-site-details button');
      const details = await until(() => browser.find('adapter-details.html?id='));
      await until(() => text(details, '#be-hosts'));
      await browser.viewport(details, ...PAGE);
      const notes = [`hosts: ${await text(details, '#be-hosts')}`, `what it does: ${await text(details, '#be-details > section:first-of-type')}`,
        `what it reaches at ${await topOf(details, ['#be-summary-reads', '#be-hosts'])} px, its last run at ${await topOf(details, ['#be-summary-run', '#be-activity-host'])} px, its code at ${await topOf(details, ['#be-code-fold', '#be-code'])} px (a screen is ${PAGE[1]} px)`];
      await surface(details, 'details-broker-after-run', PAGE);
      await browser.closeTab(details);
      return notes;
    });

    // T8: approve an adapter update that adds a domain (a local adapter), from the popup's "Site scripts and their details".
    await task('T8', 'Approve an adapter update that adds a domain', 'adapters page', async (h) => {
      const manifest = { ...store.manifest, id: 'local.example-store', name: 'Example Store (local)' };
      const source = fs.readFileSync(path.join(store.dir, 'adapter.js'), 'utf8');
      await browser.send({ ilcontoTest: 'install', manifest, source });
      if (name === 'chromium') await browser.allowUserScripts();
      await h.click(popup, '#be-open-adapters');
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

    // T11: a catalogue update that asks for more waits for approval: seen and approved from the popup.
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
      const cat = await browser.page('runner/catalogue.html');
      await until(() => browser.evaluate(cat, "document.getElementById('be-repos-empty') !== null"));
      await browser.evaluate(cat, `(async () => {
        document.getElementById('be-repo-name').value = 'Example adapters';
        document.getElementById('be-repo-url').value = ${JSON.stringify(BASE)};
        document.getElementById('be-repo-key').value = ${JSON.stringify(keys.publicKey)};
        await IlContoCataloguePage.addRepository();
        await IlContoCataloguePage.review({ repository: { id: document.querySelector('[data-id="${id}"]').dataset.repository }, id: '${id}' });
        await IlContoCataloguePage.approve();
        return true;
      })()`);
      publish([pack({ version: '1.1.0', hosts: [...manifestOf(pack()).hosts, 'api.bank.example'] })]);
      await browser.evaluate(cat, "(async () => { document.querySelector('#be-repos li [aria-label^=\"Refresh \"]').click(); return true; })()");
      await until(() => browser.evaluate(cat, `/waits for your approval/.test((document.querySelector('#be-entries [data-id="${id}"]') || { textContent: '' }).textContent)`));
      await browser.closeTab(cat);
      await browser.reload(popup);
      await browser.evaluate(popup, `IlContoPopup.show({ id: ${await tabId(bankUrl)}, windowId: 0 }).then(() => true)`);
      await sleep(600);
      await task('T11', 'See and approve a catalogue update that waits for approval', 'popup', async (h) => {
        const said = await until(() => browser.evaluate(popup, "(() => { const n = document.getElementById('be-waiting'); return n && n.checkVisibility() ? n.innerText.replace(/\\s+/g, ' ') : null; })()"), 3000);
        const badge = await browser.send({ ilcontoTest: 'badge', tabId: await tabId(bankUrl) }).then((a) => (a && a.ok ? a.value : null), () => null);
        await surface(popup, 'popup-update-waiting', POPUP, { tabs: 0 });
        let catalogue;
        if (said) {
          await h.click(popup, '#be-waiting-review');
          catalogue = await until(() => browser.find('runner/catalogue.html'));
        } else {
          // Nothing says one waits: the person finds it in the catalogue, from the panel's ☰.
          await h.click(popup, '#be-open-panel');
          const panel = await panelBeside(null);
          await h.click(panel, '#be-catalogue');
          catalogue = await until(() => browser.find('runner/catalogue.html'));
          await browser.closeTab(panel);
          const review = `#be-entries [data-id="${id}"] button`;
          await until(() => browser.evaluate(catalogue, `[...document.querySelectorAll(${JSON.stringify(review)})].some((b) => /^Review the update/.test(b.textContent))`));
          await browser.evaluate(catalogue, `[...document.querySelectorAll(${JSON.stringify(review)})].find((b) => /^Review the update/.test(b.textContent)).setAttribute('data-ux', 'review'), true`);
          await h.click(catalogue, '[data-ux="review"]');
        }
        await h.click(catalogue, '#be-approve-ok');
        const status = await until(async () => /^Updated/.test((await text(catalogue, '#be-approve-status')) || '') && text(catalogue, '#be-approve-status'));
        await browser.closeTab(catalogue);
        return [`said in the popup: ${said || 'nothing'}`, `badge: ${JSON.stringify(badge)}`, `status: ${status}`];
      });
    }
    await browser.closeTab(popup);
  }

  // T9: errors, each said where the person is, with what to do next.
  {
    const panel = await panelBeside(bankTab);
    await beside(panel);
    const exportHere = async (h) => {
      await beside(panel);
      await show(h, panel, 'site');
      const before = await text(panel, '#be-results');
      await h.click(panel, await byText(panel, HERE, 'Export now'));
      return ended(browser, panel, before);
    };
    /** A source's own "Run" in its row, then the export's end. */
    const runSource = async (h, ex) => {
      const before = await text(panel, '#be-results');
      // Where Export all's boxes say (a panel opened again: Save files), or the same chosen in the row's own menu (design D).
      await runRow(h, panel, `#be-src-list li[data-key="bundled:${ex.manifest.id}"]`, 'files');
      return ended(browser, panel, before);
    };
    await task('T9a', 'Recover from being signed out of a site (a source run)', 'side panel', async (h) => {
      await beside(panel);
      await signedIn(world, bank, false);
      // The run waits for the person to sign in, on the site's tab in front, and carries on once they are.
      const before = await text(panel, '#be-results');
      await runRow(h, panel, `#be-src-list li[data-key="bundled:${bank.manifest.id}"]`, 'files');
      const said = await until(() => browser.evaluate(panel, "(() => { const t = document.getElementById('be-results').textContent.replace(/\\s+/g, ' '); return /Waiting for you to sign in/.test(t) ? t : null; })()"), 30000);
      const signInTab = await until(() => browser.find('bank.example/accounts'), 20000);
      const banner = signInTab ? await until(() => browser.evaluate(signInTab, "document.querySelector('[data-ilconto-sign-in]') !== null"), 10000) : false;
      await browser.front(panel);
      await show(h, panel, 'sources');
      await surface(panel, 'panel-signed-out', PANEL, { tabs: 0 });
      const buttons = await browser.evaluate(panel, "[...document.querySelectorAll('#be-results button')].map((b) => b.getAttribute('aria-label') || b.textContent)");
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
      return [`said: ${said}`, `buttons: ${buttons.join(' | ')}`, `sign-in tab with its banner: ${Boolean(signInTab)}, ${Boolean(banner)}`, `after: ${after}`];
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
      await beside(panel);
      const port = ilconto.port;
      await ilconto.close();
      await show(h, panel, 'site');
      if (!(await browser.evaluate(panel, "document.querySelector('#be-here-to-ilconto').checked"))) await h.click(panel, '#be-here-to-ilconto');
      const said = await exportHere(h);
      await surface(panel, 'panel-ilconto-down', PANEL, { tabs: 0 });
      return [`port ${port}`, `said: ${said}`, `status: ${await text(panel, '#be-ex-status')}`];
    });
    results.messages.push({ where: 'Il Conto unreachable (side panel)', text: results.tasks.at(-1).notes.slice(1).join(' / ') });

    // An Il Conto too old: one from before the version's list of capabilities (a fresh stand-in, connected again).
    const older = await fakeIlConto();
    world.sites.state.loopback.add(older.port);
    older.capabilities = null;
    await task('T9d', 'Export to an Il Conto too old for the extension', 'side panel', async (h) => {
      await beside(panel);
      await show(h, panel, 'sources');
      await h.click(panel, '#be-ic-disconnect');
      await h.type(panel, '#be-ic-url', older.url);
      await h.click(panel, '#be-ic-go');
      const code = await until(() => text(panel, '#be-ic-code'));
      await older.approve(code);
      h.count.clicks += 1;
      await browser.front(panel);
      await until(async () => /^Connected/.test((await text(panel, '#be-ic-state')) || ''), 30000);
      const approval = await browser.find(`${older.url}/`);
      if (approval) await browser.closeTab(approval);
      await beside(panel);
      await show(h, panel, 'site');
      if (!(await browser.evaluate(panel, "document.querySelector('#be-here-to-ilconto').checked"))) await h.click(panel, '#be-here-to-ilconto');
      const said = await exportHere(h);
      return [`said: ${said}`, `status: ${await text(panel, '#be-ex-status')}`];
    });
    results.messages.push({ where: 'Il Conto too old (side panel)', text: results.tasks.at(-1).notes.join(' / ') });

    // T10: find and undo: a source removed by mistake, put back.
    await task('T10', 'Undo removing a source', 'side panel', async (h) => {
      await show(h, panel, 'sources');
      // Remove is the last entry of the row's "..." menu.
      const row = `#be-src-list li[data-key="bundled:${site.manifest.id}"]`;
      await h.click(panel, `${row} .be-more-btn`);
      const remove = `${row} .be-more-menu button:last-child`;
      const removed = await text(panel, remove);
      await h.click(panel, remove);
      await sleep(500);
      const undo = await browser.evaluate(panel, "[...document.querySelectorAll('button')].filter((b) => /undo|restore|put back/i.test(b.textContent) && b.checkVisibility()).map((b) => b.textContent)");
      if (undo.length > 0) {
        await browser.evaluate(panel, "[...document.querySelectorAll('button')].find((b) => /undo|restore|put back/i.test(b.textContent) && b.checkVisibility()).setAttribute('data-ux', 'undo'), true");
        await h.click(panel, '[data-ux="undo"]');
      } else {
        // Added again by hand: ticked in "Add sources", its page typed.
        if (!(await browser.evaluate(panel, "document.getElementById('be-add').open"))) await h.click(panel, '#be-add-title');
        await h.type(panel, '#be-add-search', site.manifest.name);
        const add = `#be-add-list li[data-key="bundled:${site.manifest.id}"]`;
        await until(() => browser.evaluate(panel, `Boolean(document.querySelector('${add}'))`));
        if (!(await browser.evaluate(panel, `document.querySelector('${add} input[type="checkbox"]').checked`))) await h.click(panel, `${add} input[type="checkbox"]`);
        await h.type(panel, `${add} input[type="url"]`, site.setup.page.url);
        await h.click(panel, '#be-src-add');
      }
      await sleep(400);
      const back = await text(panel, '#be-src-list');
      return [`removed with: ${removed}`, `undo offered: ${undo.join(', ') || 'none'}`, `last exports kept: ${/Last sent/.test(back || '') ? 'yes' : 'no'}`];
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
