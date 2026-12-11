// SPDX-License-Identifier: AGPL-3.0-or-later
// The usability run's states that its tasks don't pass through (the usability review of
// 2026-12-11, docs/usability/2026-12-11-usability-review.md): Update all running, waiting for
// a sign-in, the others done meanwhile, done with one skipped; the sign-in
// banner on the site; Add sources once connected; the catalogue with a signed repository and an
// entry's approval; the Build and Publish pages. In a world of its own (tests/browser/usability/run.mjs
// calls it per browser), the three synthetic example sites, the tests' own adapters left out.
// Each state audited as the run's surfaces are (tests/browser/usability/audit.mjs).

import { suite } from '../harness.mjs';
import { fakeIlConto } from '../ilconto.mjs';
import { action, addSources, connect, serve, signedIn, sleep } from '../exporting.mjs';
import { audit } from './audit.mjs';
import { adapterPack, minisignKeys, repositoryFiles } from '../../helpers/catalogue.mjs';

const PANEL = [360, 860];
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
  // The progress's words, its folded details too.
  const results = (panel) => browser.evaluate(panel, "document.getElementById('be-results').textContent.replace(/\\s+/g, ' ').trim()");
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

    // Add sources, connected, before any source: what the open tabs tick.
    for (const ex of [broker, store]) tabs.push(await browser.open(ex.setup.page.url));
    let panel = await browser.page('sidepanel/panel.html', { window: true });
    await browser.viewport(panel, ...PANEL);
    await sleep(800);
    await browser.evaluate(panel, "(() => { IlContoPanelViews.show('sources'); document.getElementById('be-add').open = true; return true; })()");
    await sleep(500);
    await shot(panel, 'state-add-sources-connected', PANEL);
    await browser.closeTab(panel);

    // Update all: before, running, waiting for the bank's sign-in, the others done, then Skip.
    await addSources(world, examples);
    panel = await browser.page('sidepanel/panel.html', { window: true });
    await browser.viewport(panel, ...PANEL);
    await browser.evaluate(panel, "(() => { IlContoPanelViews.show('sources'); return true; })()");
    await until(() => browser.evaluate(panel, "(() => { const n = document.getElementById('be-ex-ask'); return !n.hidden && n.textContent; })()"), 20000);
    await shot(panel, 'state-update-before', PANEL, ['light', 'dark']);
    await browser.evaluate(panel, "(() => { const b = document.getElementById('be-to-ilconto'); if (!b.checked) b.click(); const f = document.getElementById('be-to-files'); if (f.checked) f.click(); HTMLAnchorElement.prototype.click = function () {}; return true; })()");
    await browser.evaluate(panel, "document.getElementById('be-export-all').scrollIntoView({ block: 'center' })");
    await browser.click(panel, '#be-export-all');
    await sleep(150);
    await shot(panel, 'state-update-running', PANEL);
    const waiting = await until(async () => /Waiting for you to sign in/.test(await results(panel)) && results(panel));
    notes.push(`waiting: ${waiting}`);
    await browser.evaluate(panel, "(() => { IlContoPanelViews.show('sources'); return true; })()");
    await shot(panel, 'state-update-waiting-sign-in', PANEL, ['light', 'dark']);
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
    await sleep(500);
    await browser.front(panel);
    // The bank's sign-in tab in front made the panel show This site (it follows the active tab): back to Sources.
    await browser.evaluate(panel, "(() => { IlContoPanelViews.show('sources'); return true; })()");
    await shot(panel, 'state-update-others-done-waiting', PANEL);
    await browser.evaluate(panel, "(() => { const b = [...document.querySelectorAll('#be-results button')].find((x) => (x.getAttribute('aria-label') || '').startsWith('Skip')); b.setAttribute('data-ux', 'skip'); return true; })()");
    await browser.click(panel, '[data-ux="skip"]');
    await until(async () => !(await action(world, { action: 'export-state' })).running);
    await sleep(800);
    notes.push(`done: ${await results(panel)}`);
    await shot(panel, 'state-update-done-skipped', PANEL, ['light', 'dark']);
    await browser.closeTab(panel);
    if (signInTab) await browser.closeTab(signInTab).catch(() => null);

    // The catalogue: empty, with a signed repository, an entry's approval.
    const BASE = 'https://catalogue.example/adapters/';
    const keys = minisignKeys();
    const packs = [adapterPack('example-bank', { manifest: { id: 'catalogue.example-bank' } }), adapterPack('example-store', { manifest: { id: 'catalogue.example-store' } })];
    for (const [url, body] of repositoryFiles(BASE, keys, packs).files) world.sites.state.pages.set(url, { status: 200, type: 'application/json', body });
    const cat = await browser.page('runner/catalogue.html');
    await until(() => browser.evaluate(cat, "document.getElementById('be-repos-empty') !== null"), 20000);
    await shot(cat, 'state-catalogue-empty', PAGE);
    await browser.evaluate(cat, `(async () => {
      document.getElementById('be-repo-name').value = 'Example adapters';
      document.getElementById('be-repo-url').value = ${JSON.stringify(BASE)};
      document.getElementById('be-repo-key').value = ${JSON.stringify(keys.publicKey)};
      await IlContoCataloguePage.addRepository();
      return true;
    })()`);
    await until(() => browser.evaluate(cat, "document.querySelector('[data-id=\"catalogue.example-bank\"]') !== null"), 20000);
    await shot(cat, 'state-catalogue-with-repository', PAGE);
    await browser.evaluate(cat, "IlContoCataloguePage.review({ repository: { id: document.querySelector('[data-id=\"catalogue.example-bank\"]').dataset.repository }, id: 'catalogue.example-bank' }).then(() => true)");
    await sleep(800);
    notes.push(`catalogue approval modal: ${await browser.evaluate(cat, "(() => { const d = document.getElementById('be-approve'); return Boolean(d && d.open && d.matches(':modal')); })()")}`);
    await shot(cat, 'state-catalogue-approval', PAGE);
    await browser.closeTab(cat);

    for (const [file, label] of [['runner/build.html', 'state-build'], ['runner/publish.html', 'state-publish']]) {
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
