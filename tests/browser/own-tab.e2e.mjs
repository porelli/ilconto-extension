// SPDX-License-Identifier: AGPL-3.0-or-later
// A site that ends its session when a second tab of it loads, in both
// browsers (the operator's report of 2026-12-19: BMO said "Your session has
// timed out" in the run's copy of the person's tab, and the person's own tab
// was signed out too). The synthetic Session Bank keeps its token in the
// page's memory only and ends the session, in every tab, when a page of it
// loads where the tab says it was signed in (a copy of the tab, or the page
// loaded again):
// - run in a copy (the default), the run ends signed out, as BMO's did, and
//   only what the run opened closes: the copy and a popup its page opened
//   as it first loaded, never a tab open before (the person's signed out by
//   the site there, as BMO's was; a site that also closes its own tab as the
//   session ends closed the person's in Firefox, 2026-12-19: the page's
//   doing, which the own tab below never sets off);
// - run in the person's own tab (its folder's extension.json), it reads the
//   accounts with the token the page's own calls carry, the person told so
//   in a strip at the top of the tab, the tab never loaded again nor closed,
//   still signed in, and the guard gone after; its page's own read POST
//   (as BMO's getMySummary) goes through where the adapter declares it, and
//   where it doesn't, the guard's refusal ends the session there too;
// - a run there that fails, or that is stopped by a pause while it waits,
//   leaves the person's tab open;
// - exported as a source, the popup over that tab and the source's screen
//   in the side panel say "Reading in your tab" while it runs (ADR-1002
//   decisions 32 to 38: keep that tab open, on its site), and no longer
//   once it ended.

import assert from 'node:assert/strict';
import { after, afterEach, before, describe, test } from 'node:test';

import { BROWSERS, eventually, settled, suite } from './harness.mjs';
import { screen } from './exporting.mjs';

const HOME = 'https://session.example/';

/** The page's app: its token in memory only; a second tab of the session ends it everywhere. */
const APP = `(() => {
  const state = document.getElementById('state');
  let token = null;
  const channel = new BroadcastChannel('session-bank');
  const ended = () => {
    token = null;
    state.textContent = 'Your session has timed out (SYNTHETIC/SESSION/001)';
    fetch('/api/end').catch(() => {});
    // Where the site says so, the page closes its tab as its session ends (a browser lets it
    // close a tab its script opened, and Firefox one of a single page).
    if (document.documentElement.dataset.closes === '1') window.close();
  };
  channel.onmessage = (event) => {
    if (event.data === 'ended') ended();
  };
  // The app's own calls, with its session, as a signed-in page sends them: a read, and a read
  // POST (its summary, as BMO's getMySummary) which, refused, ends the session as BMO's did.
  setInterval(() => {
    if (token === null) return;
    fetch('/api/summary', { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: '{}' })
      .then((r) => r.ok, () => false)
      .then((ok) => {
        if (token === null) return;
        if (ok) {
          fetch('/api/ping', { headers: { authorization: 'Bearer ' + token } }).catch(() => {});
          return;
        }
        channel.postMessage('ended');
        ended();
      });
  }, 300);
  window.__signIn = async () => {
    token = (await (await fetch('/api/sign-in')).json()).token;
    sessionStorage.setItem('signed', '1');
    state.textContent = 'signed in';
    return true;
  };
  if (document.documentElement.dataset.popup === '1') window.open('https://session.example/popup');
  if (sessionStorage.getItem('signed') === '1') {
    channel.postMessage('ended');
    ended();
  } else {
    state.textContent = 'signed out';
  }
})();`;

for (const name of BROWSERS) {
  describe(`a site that ends its session in a second tab, in ${name}`, { concurrency: false }, () => {
    let world;
    const bank = { tokens: new Set(), summed: new Map(), fail: false, popup: false, closes: false, served: 0 };
    before(async () => {
      world = await suite(name);
      world.sites.state.handlers.set('session.example', (req, body, url) => {
        const json = (status, value) => ({ status, type: 'application/json', body: Buffer.from(JSON.stringify(value)) });
        const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
        if (url.pathname === '/') {
          bank.served += 1;
          return { status: 200, type: 'text/html', body: Buffer.from(`<!doctype html><html data-popup="${bank.popup ? 1 : 0}" data-closes="${bank.closes ? 1 : 0}"><title>Session Bank</title><p id="state">loading</p><script src="/app.js"></script></html>`) };
        }
        if (url.pathname === '/app.js') return { status: 200, type: 'text/javascript', body: Buffer.from(APP) };
        if (url.pathname === '/popup') return { status: 200, type: 'text/html', body: Buffer.from('<!doctype html><title>Session Bank popup</title>') };
        if (url.pathname === '/api/sign-in') {
          const made = `tok-SYNTHETIC-${bank.tokens.size + 1}`;
          bank.tokens.add(made);
          return json(200, { token: made });
        }
        if (url.pathname === '/api/end') {
          bank.tokens.clear();
          return json(200, {});
        }
        if (url.pathname === '/api/ping') return json(bank.tokens.has(token) ? 200 : 401, {});
        if (url.pathname === '/api/summary') {
          if (!bank.tokens.has(token)) return json(401, {});
          bank.summed.set(token, Date.now());
          return json(200, {});
        }
        if (url.pathname === '/api/accounts') {
          if (bank.fail) return json(500, {});
          // The session holds while the page's summary call keeps coming (the last within a second).
          if (!bank.tokens.has(token) || !(Date.now() - (bank.summed.get(token) || 0) < 1000)) return json(401, {});
          return json(200, { accounts: [{ account_id: 'SYNTHETIC-1', institution_name: 'Session Bank', source: 'session_bank', name: 'Everyday (SYNTHETIC)', currency: 'CAD' }] });
        }
        return json(404, {});
      });
    });
    after(() => world.close());
    afterEach(async () => {
      Object.assign(bank, { fail: false, popup: false, closes: false });
      await send({ ilcontoTest: 'resume-all' });
      for (const t of await send({ ilcontoTest: 'tabs' })) {
        if (String(t.url).startsWith(HOME)) await send({ ilcontoTest: 'close-tab', tabId: t.id }).catch(() => {});
      }
    });

    const send = async (message) => {
      const answer = await world.browser.send(message);
      if (!answer.ok) throw new Error(answer.error);
      return answer.value;
    };
    const tabIds = async () => (await send({ ilcontoTest: 'tabs' })).map((t) => t.id);
    /** The person's tab, signed in: its page, its id, and a mark that a load would lose. */
    async function signedIn() {
      const tab = await world.browser.open(HOME);
      await eventually(async () => (await world.browser.evaluate(tab, "document.getElementById('state').textContent")) === 'signed out');
      await world.browser.evaluate(tab, '(async () => { await window.__signIn(); window.__kept = "still here"; return true; })()');
      const found = (await send({ ilcontoTest: 'tabs' })).filter((t) => t.url === HOME).map((t) => t.id).sort((a, b) => b - a)[0];
      return { tab, tabId: found };
    }
    const look = (tab) => world.browser.evaluate(tab, `JSON.stringify({
      state: document.getElementById('state').textContent,
      kept: window.__kept || null,
      banner: document.querySelector('[data-ilconto-sign-in]') !== null,
    })`).then(JSON.parse);
    const noRulesLeft = async () => assert.deepEqual((await send({ ilcontoTest: 'rules' })).filter((r) => r.id >= 1_000_000), []);

    test('in a copy of the tab the site ends the session, and only what the run opened closes', async () => {
      bank.popup = true;
      const person = await signedIn();
      const before = await tabIds();
      const report = await send({ ilcontoTest: 'run', tabId: person.tabId, adapter: { kind: 'bundled', id: 'test.session-copy' } });
      // Signed out, as BMO's; or, where the browser lets a page close a tab of one page (Firefox, the
      // copy), the copy's page closed it as the session ended: either way the copy read nothing.
      const end = [report.result.outcome, report.result.outcome === 'failed' ? report.result.reason : null];
      assert.ok(end[0] === 'signed_out' || (end[0] === 'failed' && end[1] === 'the tab closed'), JSON.stringify(report.result));
      // The copy and the popup its page opened are gone; every tab open before is still open, the person's too.
      const now = await tabIds();
      assert.deepEqual(before.filter((id) => !now.includes(id)), [], 'a tab open before the run closed');
      assert.deepEqual(now.filter((id) => !before.includes(id)), [], 'a tab the run opened stayed');
      // The site ended the person's session there too, as BMO's did: its tab open all the same.
      assert.match((await look(person.tab)).state, /timed out/);
      await noRulesLeft();
    });

    test("in the person's own tab it reads, says so there, and leaves the tab open, as it was, still signed in", async () => {
      // A site that closes its tabs as its session ends: no second tab, so nothing ends it.
      bank.closes = true;
      const person = await signedIn();
      const served = bank.served;
      const id = await send({ ilcontoTest: 'run-start', tabId: person.tabId, adapter: { kind: 'bundled', id: 'test.session-tab' } });
      const done = send({ ilcontoTest: 'run-wait', id });
      const { report } = await done;
      assert.equal(report.result.outcome, 'complete', JSON.stringify(report.result));
      assert.deepEqual(report.outputs.accounts.map((a) => a.account_id), ['SYNTHETIC-1']);
      const after = await look(person.tab);
      assert.deepEqual(after, { state: 'signed in', kept: 'still here', banner: false });
      assert.equal(bank.served, served, "the person's page was never loaded again");
      assert.ok((await tabIds()).includes(person.tabId));
      await noRulesLeft();
    });

    test("in the person's own tab, the page's own read POST refused ends the session, as BMO's did; declared, it doesn't", async () => {
      const person = await signedIn();
      const report = await send({ ilcontoTest: 'run', tabId: person.tabId, adapter: { kind: 'bundled', id: 'test.session-undeclared' } });
      // The guard held the page's POST, so the site ended the session: the adapter's read was refused.
      assert.equal(report.result.outcome, 'signed_out', JSON.stringify(report.result));
      assert.deepEqual(report.notice.page_writes, ['POST session.example/api/summary']);
      assert.match((await look(person.tab)).state, /timed out/);
      assert.ok((await tabIds()).includes(person.tabId), "the person's tab still open");
      await noRulesLeft();
    });

    test("the strip at the top of the person's tab says the run is there while it goes on", async () => {
      // Not signed in: the run waits for the page's call, and the person sees why their tab is busy.
      const tab = await world.browser.open(HOME);
      await eventually(async () => (await world.browser.evaluate(tab, "document.getElementById('state').textContent")) === 'signed out');
      const tabId = (await send({ ilcontoTest: 'tabs' })).filter((t) => t.url === HOME).map((t) => t.id).sort((a, b) => b - a)[0];
      const id = await send({ ilcontoTest: 'run-start', tabId, adapter: { kind: 'bundled', id: 'test.session-tab' } });
      await eventually(async () => (await look(tab)).banner, 'no strip in the tab');
      // The person signs in there meanwhile: the page's next call carries the session, and the run reads with it.
      await world.browser.evaluate(tab, '(async () => { await window.__signIn(); window.__kept = "still here"; return true; })()');
      const { report } = await send({ ilcontoTest: 'run-wait', id });
      assert.equal(report.result.outcome, 'complete', JSON.stringify(report.result));
      assert.deepEqual(await look(tab), { state: 'signed in', kept: 'still here', banner: false });
    });

    test("exported as a source, the popup over the person's tab and its screen in the side panel say it reads in that tab while it runs", async () => {
      const act = (message) => send({ ilcontoTest: 'action', message });
      // Not signed in: the run waits for the page's call, long enough to be seen.
      const tab = await world.browser.open(HOME);
      await eventually(async () => (await world.browser.evaluate(tab, "document.getElementById('state').textContent")) === 'signed out');
      const tabId = (await send({ ilcontoTest: 'tabs' })).filter((t) => t.url === HOME).map((t) => t.id).sort((a, b) => b - a)[0];
      const source = await act({ action: 'export-source-add', adapter: { kind: 'bundled', id: 'test.session-tab' }, url: HOME });
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      const popup = await world.browser.page('runner/popup.html');
      const note = (page) => world.browser.evaluate(page, "(document.querySelector('[data-line=\"own-tab\"]') || { textContent: null }).textContent");
      const SAID = 'Reading in your tab: keep it open, and on this site, until the run ends.';
      try {
        await act({ action: 'export-all', keys: [source.key], files: true, ilconto: false });
        const running = await eventually(async () => (await act({ action: 'export-state' })).results.find((r) => r.own_tab === true && Number.isInteger(r.tab_id)), 'never said to run in the own tab');
        assert.equal(running.tab_id, tabId, "it runs in the person's tab");
        await world.browser.evaluate(popup, `IlContoPopup.show({ id: ${tabId}, windowId: 0 }).then(() => true)`);
        assert.equal(await eventually(async () => (await note(popup)) === SAID && SAID, 'the popup never said it'), SAID);
        // No "Go to its tab" there: it is the tab the popup is over.
        assert.equal(await world.browser.evaluate(popup, "document.getElementById('be-popup-front')"), null);
        await screen(world, panel, source.key);
        const shown = await settled(async () => (await note(panel)) === SAID && SAID);
        const seen = shown || await world.browser.evaluate(panel, "JSON.stringify({ now: document.getElementById('be-now').textContent, current: IlContoPanelScreens.current, results: (IlContoExportPage.state || { results: [] }).results.map((r) => [r.key, r.status, r.own_tab, r.tab_id, r.waiting]) })");
        assert.equal(seen, SAID, 'the panel never said it');
        // The person signs in there: the run reads, ends, and neither says it any more.
        await world.browser.evaluate(tab, '(async () => { await window.__signIn(); return true; })()');
        await eventually(async () => !(await act({ action: 'export-state' })).running, 'the export never ended');
        for (const [page, which] of [[popup, 'popup'], [panel, 'panel']]) await eventually(async () => (await note(page)) === null, `${which} still says it`);
      } finally {
        await world.browser.closeTab(popup);
        await world.browser.closeTab(panel);
        await act({ action: 'export-stop' }).catch(() => null);
        await eventually(async () => !(await act({ action: 'export-state' })).running && !(typeof (await send({ ilcontoTest: 'running' })) === 'number'), 'the export never stopped');
        await act({ action: 'export-source-remove', key: source.key }).catch(() => null);
      }
    });

    test("a run in the person's tab that fails, or that a pause stops while it waits, leaves the tab open", async () => {
      bank.fail = true;
      const person = await signedIn();
      const failed = await send({ ilcontoTest: 'run', tabId: person.tabId, adapter: { kind: 'bundled', id: 'test.session-tab' } });
      assert.equal(failed.result.outcome, 'failed');
      assert.deepEqual(await look(person.tab), { state: 'signed in', kept: 'still here', banner: false });
      bank.fail = false;

      // Signed out: the run waits for a call that never comes, and the person pauses the site meanwhile.
      await world.browser.evaluate(person.tab, '(() => { sessionStorage.clear(); return true; })()');
      const tab = await world.browser.open(HOME);
      await eventually(async () => (await world.browser.evaluate(tab, "document.getElementById('state').textContent")) === 'signed out');
      const tabId = (await send({ ilcontoTest: 'tabs' })).filter((t) => t.url === HOME).map((t) => t.id).sort((a, b) => b - a)[0];
      const before = await tabIds();
      const id = await send({ ilcontoTest: 'run-start', tabId, adapter: { kind: 'bundled', id: 'test.session-tab' } });
      await eventually(async () => (await look(tab)).banner, 'no strip in the tab');
      await send({ ilcontoTest: 'action', message: { action: 'pause', scope: 'site', tabId, until: 'resume' } });
      const stopped = await send({ ilcontoTest: 'run-wait', id });
      assert.ok(stopped.report.skipped || stopped.report.result.outcome === 'failed', JSON.stringify(stopped));
      const now = await tabIds();
      assert.deepEqual(before.filter((t) => !now.includes(t)), [], 'a tab open before the run closed');
      await noRulesLeft();
    });
  });
}
