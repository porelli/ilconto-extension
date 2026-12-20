// SPDX-License-Identifier: AGPL-3.0-or-later
// The usability run's states that its tasks don't pass through (the usability review of
// 2026-12-11, docs/usability/2026-12-11-usability-review.md), on the side panel by source (the
// redesign of 2026-12-19, step 2): the home and the source's screen before Export all, running,
// waiting for a sign-in, the others done meanwhile, done with one skipped, a source's history
// and its last run's blocked hosts, at 360 and 320 px; the sign-in
// banner on the site; Settings (step 5: Add sources once connected, every part, at its page's
// width and at 320 px) and its Catalogue with a signed repository; the catalogue's entries and an
// entry's approval; the Build and Publish pages. In a world of its own (tests/browser/usability/run.mjs
// calls it per browser), the three synthetic example sites, the tests' own adapters left out.
// Each state audited as the run's surfaces are (tests/browser/usability/audit.mjs).

import { suite } from '../harness.mjs';
import { fakeIlConto } from '../ilconto.mjs';
import { action, addSources, connect, goesTo, serve, signedIn, sleep } from '../exporting.mjs';
import { audit } from './audit.mjs';
import { adapterPack, minisignKeys, repositoryFiles } from '../../helpers/catalogue.mjs';

const PANEL = [360, 860];
const NARROW = [320, 860];
const PAGE = [1280, 900];

/** Until `fn()` answers something truthy, or `ms`; answers it (or null). */
async function until(fn, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(150);
  }
  return null;
}

/** The states in browser `name`, audited into `dir`: `{surfaces, notes}`. */
export async function states(name, dir) {
  const surfaces = [];
  const notes = [];
  const world = await suite(name, { testAdapters: false });
  const ilconto = await fakeIlConto();
  world.sites.state.loopback.add(ilconto.port);
  const { browser } = world;
  const shot = async (page, label, [w, h], themes = ['light']) => {
    for (const theme of themes) surfaces.push(await audit(browser, page, { name: `${label}-${theme}`, dir, width: w, height: h, theme, tabs: 0 }));
  };
  // What the panel shows: the source's screen (its status region, Now and its last run), else the home's sources.
  const results = (panel) => browser.evaluate(panel, "(() => { const on = !document.getElementById('be-source').hidden; return (on ? ['be-screen-name', 'be-screen-status', 'be-now', 'be-result'] : ['be-home-list']).map((id) => document.getElementById(id).textContent).join(' | ').replace(/\\s+/g, ' ').trim(); })()");
  const home = (panel) => browser.evaluate(panel, "(() => { IlContoPanelScreens.show(null, { person: true }); return true; })()");
  const screenOf = (panel, k) => browser.evaluate(panel, `(() => { IlContoPanelScreens.show(${JSON.stringify(k)}, { person: true }); return true; })()`);
  const tabs = [];
  try {
    const examples = serve(world);
    const [bank, broker, store] = examples;
    // The bank signed out: its run waits for the person (a failed run is the run's T9b and T9c).
    await signedIn(world, bank, false);
    for (const ex of [broker, store]) await signedIn(world, ex);
    await connect(world, ilconto);
    const approval = await browser.find(`${ilconto.url}/`);
    if (approval) await browser.closeTab(approval);

    // The panel before any source: getting started.
    let panel = await browser.page('sidepanel/panel.html', { window: true });
    await browser.viewport(panel, ...PANEL);
    await until(() => browser.evaluate(panel, "typeof IlContoPanelScreens !== 'undefined' && !document.getElementById('be-setup').hidden"), 20000);
    await shot(panel, 'state-home-no-sources', PANEL, ['light', 'dark']);
    await browser.closeTab(panel);

    // Settings › Sources, Add sources open, connected, before any source: what the open tabs tick (Settings in their window).
    for (const ex of [broker, store]) tabs.push(await browser.open(ex.setup.page.url));
    const settings = await browser.page('runner/settings.html#add');
    await until(() => browser.evaluate(settings, "document.getElementById('be-add').open && document.querySelectorAll('#be-add-list li').length > 0"), 20000);
    notes.push(`settings, add sources ticked: ${await browser.evaluate(settings, "[...document.querySelectorAll('#be-add-list li')].filter((li) => li.querySelector('input[type=checkbox]').checked).map((li) => li.dataset.key).join(', ')")}`);
    await shot(settings, 'state-settings-add-sources-connected', PAGE, ['light', 'dark']);
    await shot(settings, 'state-settings-add-sources-connected-320', NARROW);
    await browser.closeTab(settings);

    // Export all: before, running, waiting for the bank's sign-in, the others done, then Skip; the home and the screens.
    await addSources(world, examples);
    panel = await browser.page('sidepanel/panel.html', { window: true });
    await browser.viewport(panel, ...PANEL);
    await until(() => browser.evaluate(panel, "typeof IlContoPanelScreens !== 'undefined' && document.querySelectorAll('#be-home-list .be-home-source').length === 3"), 20000);
    await until(() => browser.evaluate(panel, "(() => { const n = document.getElementById('be-ex-ask'); return !n.hidden && n.textContent; })()"), 20000);
    await shot(panel, 'state-home-before', PANEL, ['light', 'dark']);
    await shot(panel, 'state-home-before-320', NARROW);
    await screenOf(panel, `bundled:${broker.manifest.id}`);
    await shot(panel, 'state-screen-idle', PANEL);
    await home(panel);
    await goesTo(world, panel, { ilconto: true });
    await browser.evaluate(panel, "(() => { HTMLAnchorElement.prototype.click = function () {}; return true; })()");
    await browser.evaluate(panel, "document.getElementById('be-export-all').scrollIntoView({ block: 'center' })");
    await browser.click(panel, '#be-export-all');
    // The panel follows the export: the source waiting for the person (the bank, first), else the one running.
    await until(() => browser.evaluate(panel, "!document.getElementById('be-source').hidden"), 20000);
    await shot(panel, 'state-screen-running', PANEL);
    const waiting = await until(async () => /Now: waiting for you/.test(await results(panel)) && results(panel));
    notes.push(`waiting: ${waiting}`);
    await shot(panel, 'state-screen-waiting-sign-in', PANEL, ['light', 'dark']);
    await shot(panel, 'state-screen-waiting-sign-in-320', NARROW);
    const signInTab = await until(() => browser.find('bank.example/accounts'), 20000);
    if (signInTab) {
      await browser.viewport(signInTab, 1280, 800);
      await sleep(400);
      await shot(signInTab, 'state-site-sign-in-banner', [1280, 800]);
    }
    await until(async () => {
      const s = await action(world, { action: 'export-state' });
      return s.results.slice(1).every((r) => r.status && r.status !== 'running' && !r.waiting) && s;
    });
    await browser.front(panel);
    await until(() => browser.evaluate(panel, "/^Now: waiting for you/.test(document.getElementById('be-screen-status').textContent)"), 20000);
    await shot(panel, 'state-screen-others-done-waiting', PANEL);
    await home(panel);
    notes.push(`home, others done: ${await results(panel)}`);
    await shot(panel, 'state-home-others-done-waiting', PANEL);
    await screenOf(panel, `bundled:${bank.manifest.id}`);
    await browser.evaluate(panel, "(() => { const b = [...document.querySelectorAll('#be-now button')].find((x) => (x.getAttribute('aria-label') || '').startsWith('Skip')); b.setAttribute('data-ux', 'skip'); return true; })()");
    await browser.click(panel, '[data-ux="skip"]');
    await until(async () => !(await action(world, { action: 'export-state' })).running);
    notes.push(`done, as the background ended it: ${await results(panel)}`);
    // The panel told it ended (it asks at once): its screen drawn as things are then.
    await until(() => browser.evaluate(panel, "IlContoExportPage.state.running === false && document.querySelectorAll('#be-result [data-line]').length > 0"), 20000);
    notes.push(`done: ${await results(panel)}`);
    await shot(panel, 'state-screen-done-skipped', PANEL, ['light', 'dark']);
    // A source that ran: its last run with what was blocked, its history open (its network, its earlier runs).
    await screenOf(panel, `bundled:${store.manifest.id}`);
    await browser.evaluate(panel, "(() => { document.getElementById('be-history').open = true; const b = document.getElementById('be-screen-blocked'); if (b) b.open = true; return true; })()");
    notes.push(`store, blocked: ${await browser.evaluate(panel, "(document.getElementById('be-screen-blocked') || { textContent: 'none' }).textContent.replace(/\\s+/g, ' ')")}`);
    await shot(panel, 'state-screen-history', PANEL, ['light', 'dark']);
    await shot(panel, 'state-screen-history-320', NARROW);
    await home(panel);
    await shot(panel, 'state-home-done', PANEL);
    await browser.closeTab(panel);
    if (signInTab) await browser.closeTab(signInTab).catch(() => null);

    // Settings with its sources (their last exports, Select, Remove), each part, at its page's width and at 320 px.
    const full = await browser.page('runner/settings.html');
    await until(() => browser.evaluate(full, "document.querySelectorAll('#be-src-list li').length === 3"), 20000);
    await shot(full, 'state-settings', PAGE, ['light', 'dark']);
    await shot(full, 'state-settings-320', NARROW, ['light', 'dark']);
    await browser.closeTab(full);

    // The catalogue: empty, with a signed repository, an entry's approval.
    const BASE = 'https://catalogue.example/adapters/';
    const keys = minisignKeys();
    const packs = [adapterPack('example-bank', { manifest: { id: 'catalogue.example-bank' } }), adapterPack('example-store', { manifest: { id: 'catalogue.example-store' } })];
    for (const [url, body] of repositoryFiles(BASE, keys, packs).files) world.sites.state.pages.set(url, { status: 200, type: 'application/json', body });
    // The repositories: Settings › Catalogue.
    const repos = await browser.page('runner/settings.html#catalogue');
    await until(() => browser.evaluate(repos, "Boolean(globalThis.IlContoCataloguePage) && document.getElementById('be-repos-empty').hidden === false"), 20000);
    await shot(repos, 'state-settings-catalogue-empty', PAGE);
    await browser.evaluate(repos, `(async () => {
      document.getElementById('be-repo-name').value = 'Example adapters';
      document.getElementById('be-repo-url').value = ${JSON.stringify(BASE)};
      document.getElementById('be-repo-key').value = ${JSON.stringify(keys.publicKey)};
      await IlContoCataloguePage.addRepository();
      return true;
    })()`);
    notes.push(`settings, repository added: ${await browser.evaluate(repos, "document.getElementById('be-status').textContent")}`);
    await shot(repos, 'state-settings-catalogue-with-repository', PAGE);
    await browser.closeTab(repos);
    // What they offer: the developer page.
    const cat = await browser.page('runner/catalogue.html');
    await until(() => browser.evaluate(cat, "document.querySelector('[data-id=\"catalogue.example-bank\"]') !== null"), 20000);
    await shot(cat, 'state-catalogue-with-repository', PAGE);
    await browser.evaluate(cat, "IlContoCataloguePage.review({ repository: { id: document.querySelector('[data-id=\"catalogue.example-bank\"]').dataset.repository }, id: 'catalogue.example-bank' }).then(() => true)");
    await sleep(800);
    notes.push(`catalogue approval modal: ${await browser.evaluate(cat, "(() => { const d = document.getElementById('be-approve'); return Boolean(d && d.open && d.matches(':modal')); })()")}`);
    await shot(cat, 'state-catalogue-approval', PAGE);
    await browser.closeTab(cat);

    for (const [file, label] of [['runner/build.html', 'state-build'], ['runner/publish.html', 'state-publish'], ['runner/adapters.html', 'state-scripts']]) {
      const page = await browser.page(file);
      await sleep(1200);
      await shot(page, label, PAGE);
      await browser.closeTab(page);
    }
  } catch (e) {
    notes.push(`failed: ${e && e.stack}`);
  } finally {
    for (const t of tabs) await browser.closeTab(t).catch(() => null);
    await ilconto.close().catch(() => null);
    await world.close();
  }
  return { surfaces, notes };
}
