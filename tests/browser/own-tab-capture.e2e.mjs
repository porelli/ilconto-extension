// SPDX-License-Identifier: AGPL-3.0-or-later
// A run in the person's own tab of a single-page app whose authorized calls
// come only when the person opens a page of it (a route change, no load), in
// both browsers (the operator's BMO run of 2026-12-21, ADR-1002 decision 39:
// the person clicked BMO's "Accounts" about 6 s in, and the capture saw no
// request in its 60 s; Export all then opened a second BMO tab for its
// sign-in wait, and BMO ended the session in the person's tab):
// - the capture listens before the strip shows, so a click as soon as it
//   shows is seen, by fetch and by XHR;
// - a header still missing a few seconds in: the strip says "Open any
//   account in this tab now" with the seconds left, and the page is never
//   loaded again for it;
// - signed out, Export all waits on the person's own tab, opening none, its
//   strip saying to sign in there, and carries on from that tab once they
//   signed in.

import assert from 'node:assert/strict';
import { after, afterEach, before, describe, test } from 'node:test';

import { BROWSERS, eventually, suite } from './harness.mjs';

const HOME = 'https://spa.example/';
const SIGN_IN = 'https://spa.example/login';
const TOKEN = 'Bearer tok-SYNTHETIC-spa';

/** The page's app: once loaded it calls nothing; opening "Accounts" changes its route and calls the API, by fetch or XHR. */
const APP = `(() => {
  const state = document.getElementById('state');
  const how = document.documentElement.dataset.how;
  const call = () => {
    if (how === 'xhr') {
      const x = new XMLHttpRequest();
      x.open('GET', '/api/accounts');
      x.setRequestHeader('authorization', ${JSON.stringify(TOKEN)});
      x.send();
      return;
    }
    fetch('/api/accounts', { headers: { authorization: ${JSON.stringify(TOKEN)} } }).catch(() => {});
  };
  const link = document.getElementById('accounts');
  if (link) {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      history.pushState({}, '', '/accounts');
      state.textContent = 'accounts';
      call();
    });
  }
  window.__loads = (Number(sessionStorage.getItem('loads')) || 0) + 1;
  sessionStorage.setItem('loads', String(window.__loads));
})();`;

for (const name of BROWSERS) {
  describe(`a single-page app run in the person's own tab, in ${name}`, { concurrency: false }, () => {
    let world;
    const bank = { signedIn: true, how: 'fetch', served: 0, authorized: 0 };
    before(async () => {
      world = await suite(name);
      world.sites.state.handlers.set('spa.example', (req, body, url) => {
        const json = (status, value) => ({ status, type: 'application/json', body: Buffer.from(JSON.stringify(value)) });
        if (url.pathname === '/' || url.pathname === '/accounts' || url.pathname === '/login') {
          bank.served += 1;
          const page = bank.signedIn && url.pathname !== '/login'
            ? '<p id="state">home</p><a id="accounts" href="/accounts">Accounts</a>'
            : '<p id="state">sign in</p>';
          return { status: 200, type: 'text/html', body: Buffer.from(`<!doctype html><html data-how="${bank.how}"><title>SPA Bank</title>${page}<script src="/app.js"></script></html>`) };
        }
        if (url.pathname === '/app.js') return { status: 200, type: 'text/javascript', body: Buffer.from(APP) };
        if (url.pathname === '/api/state') return json(200, { signed_in: bank.signedIn });
        if (url.pathname === '/api/accounts') {
          if (req.headers.authorization !== TOKEN || !bank.signedIn) return json(401, {});
          bank.authorized += 1;
          return json(200, { accounts: [{ account_id: 'SYNTHETIC-SPA-1', institution_name: 'SPA Bank', source: 'spa_bank', name: 'Everyday (SYNTHETIC)', currency: 'CAD' }] });
        }
        return json(404, {});
      });
    });
    after(() => world.close());
    afterEach(async () => {
      Object.assign(bank, { signedIn: true, how: 'fetch' });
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
    /** The person's tab at `url`, loaded: its page and its id. */
    async function opened(url) {
      const tab = await world.browser.open(url);
      await eventually(async () => (await world.browser.evaluate(tab, "document.getElementById('state') ? document.getElementById('state').textContent : ''")) !== '');
      const found = (await send({ ilcontoTest: 'tabs' })).filter((t) => String(t.url).startsWith(HOME)).map((t) => t.id).sort((a, b) => b - a)[0];
      return { tab, tabId: found };
    }
    /** The banners put in tab `tabId` since `from`: their words. */
    const banners = async (tabId, from) => (await send({ ilcontoTest: 'banners', from })).filter((b) => b.tabId === tabId).map((b) => b.words);
    const loads = (tab) => world.browser.evaluate(tab, 'window.__loads');
    const click = (tab) => world.browser.evaluate(tab, "(() => { document.getElementById('accounts').click(); return true; })()");

    for (const how of ['fetch', 'xhr']) {
      test(`a click as soon as the strip shows is captured (${how}): the capture listens first`, async () => {
        bank.how = how;
        const from = (await send({ ilcontoTest: 'banners' })).length;
        const person = await opened(HOME);
        const id = await send({ ilcontoTest: 'run-start', tabId: person.tabId, adapter: { kind: 'bundled', id: 'test.spa-tab' } });
        // The person clicks the moment the strip says the run is there.
        await eventually(async () => (await banners(person.tabId, from)).some((w) => w && /reading/.test(w.text)), 'no strip in the tab');
        await click(person.tab);
        const { report } = await send({ ilcontoTest: 'run-wait', id });
        assert.equal(report.result.outcome, 'complete', JSON.stringify(report.result));
        assert.deepEqual(report.outputs.accounts.map((a) => a.account_id), ['SYNTHETIC-SPA-1']);
        assert.equal(await loads(person.tab), 1, 'never loaded again');
      });
    }

    test('a header still missing: the strip asks to open any account now, counting the seconds down, and the page is never loaded again', async () => {
      const from = (await send({ ilcontoTest: 'banners' })).length;
      const person = await opened(HOME);
      const served = bank.served;
      const id = await send({ ilcontoTest: 'run-start', tabId: person.tabId, adapter: { kind: 'bundled', id: 'test.spa-tab' } });
      const counted = async () => (await banners(person.tabId, from)).filter((w) => w && w.countdown !== undefined);
      await eventually(async () => (await counted()).length >= 2, 'no countdown in the strip');
      const shown = await counted();
      assert.match(shown[0].text, /^Open any account in this tab now/);
      const left = shown.map((w) => Number(/^(\d+) seconds? left$/.exec(w.countdown)[1]));
      assert.ok(left[0] <= 60 && left[0] > 40, JSON.stringify(left));
      assert.ok(left.at(-1) < left[0], `counting down: ${JSON.stringify(left)}`);
      await click(person.tab);
      const { report } = await send({ ilcontoTest: 'run-wait', id });
      assert.equal(report.result.outcome, 'complete', JSON.stringify(report.result));
      assert.equal(bank.served, served, "the person's page was never loaded again");
      assert.equal(await loads(person.tab), 1);
      // Once the header came, the run's own words came back; once it ended, no strip.
      const words = await banners(person.tabId, from);
      assert.equal(words.at(-1), null);
      assert.match(words.at(-2).text, /reading/);
      assert.match(report.logs.join('\n'), /no captured header came within 3 s, so its banner asked you to open any account there/);
    });

    test('signed out, Export all waits on the person\'s own tab, opening none, and carries on from it once they signed in', async () => {
      const act = (message) => send({ ilcontoTest: 'action', message });
      bank.signedIn = false;
      const from = (await send({ ilcontoTest: 'banners' })).length;
      const person = await opened(SIGN_IN);
      const before = await tabIds();
      const source = await act({ action: 'export-source-add', adapter: { kind: 'bundled', id: 'test.spa-tab' }, url: HOME });
      try {
        await act({ action: 'export-all', keys: [source.key], files: true, ilconto: false });
        const waiting = await eventually(async () => (await act({ action: 'export-state' })).results.find((r) => r.key === source.key && r.waiting === true), 'it never waited');
        assert.equal(waiting.tab_id, person.tabId, "it waits on the person's tab");
        assert.deepEqual((await tabIds()).filter((t) => !before.includes(t)), [], 'no tab opened');
        await eventually(async () => (await banners(person.tabId, from)).some((w) => w && /^Sign in to .* in this tab/.test(w.text)), 'the strip never said to sign in there');
        // "Sign in" on its line: that tab to the front, still no other.
        await act({ action: 'export-sign-in', key: source.key });
        assert.deepEqual((await tabIds()).filter((t) => !before.includes(t)), [], 'no tab opened by Sign in');
        // Signed in there: the page loads on the site, the run goes again in that tab, and the person opens an account.
        bank.signedIn = true;
        const runs = (await send({ ilcontoTest: 'banners' })).length;
        await world.browser.evaluate(person.tab, "(() => { location.href = '/'; return true; })()");
        await eventually(async () => (await banners(person.tabId, runs)).some((w) => w && /reading/.test(w.text)), 'it never ran again in the tab');
        await eventually(async () => {
          try {
            return await click(person.tab);
          } catch {
            return false;
          }
        }, 'the page never showed its accounts link');
        await eventually(async () => !(await act({ action: 'export-state' })).running, 'the export never ended');
        const ended = (await act({ action: 'export-state' })).results.find((r) => r.key === source.key);
        assert.equal(ended.status, 'complete', JSON.stringify(ended));
        assert.deepEqual((await tabIds()).filter((t) => !before.includes(t)), [], 'no tab opened');
        assert.ok((await tabIds()).includes(person.tabId), "the person's tab still open");
      } finally {
        await act({ action: 'export-stop' }).catch(() => null);
        await act({ action: 'export-source-remove', key: source.key }).catch(() => null);
      }
    });
  });
}
