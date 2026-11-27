// SPDX-License-Identifier: AGPL-3.0-or-later
// The CommBank adapter (adapters/commbank, ADR-1003) beyond its
// synthetic run: the server action it finds and calls, the export's windows,
// and how it ends when the session or NetBank isn't as it expects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { ADAPTERS, runAdapter, text } from './helpers/harness-x3b.mjs';

const DIR = path.join(ADAPTERS, 'commbank');
const BANKING = '/banking';
const STATEMENTS = '/banking/accounts/statements';
const CHUNK = '/banking/_next/static/chunks/app/statements-synthetic.js';
const ACTION_ID = `7f3a9c${'0'.repeat(34)}c0ffee01`;
const on = (method, pathname, answer) => (m, url, body, headers) => (m === method && url.pathname === pathname ? answer(body, headers) : undefined);
const exported = (csv) => text(`0:{"a":"$@1"}\n1:{"success":true,"data":{"content":"${Buffer.from(csv).toString('base64')}"}}\n`);
const HEADER = 'Transaction Date,Description,Amount,Balance\n';
/** The site's last import was 2021-05-01, before the CSV's start, for its statement: these runs' is the export's own. */
const SINCE = '2026-10-01';
/** `answer`, NetBank listing no statements (these runs are the export's). */
const withoutStatements = (answer) => (m, url, body, headers) => (m === 'GET' && url.pathname === STATEMENTS && url.searchParams.has('accountId')
  ? text('0:{"a":"$@1"}\n1:{"financialYears":[],"statements":[]}\n') : answer(m, url, body, headers));

test('the export is the action named in the scripts, posted for each account and window', async () => {
  const posts = [];
  const gets = [];
  await runAdapter(DIR, {
    since: SINCE,
    answer: (m, url, body, headers) => {
      if (m !== 'POST') gets.push({ path: url.pathname, rsc: headers.rsc });
      else {
        posts.push({ body: JSON.parse(body), headers });
        return exported(HEADER);
      }
      return undefined;
    },
  });
  assert.deepEqual(gets.map((g) => g.path), [BANKING, STATEMENTS, '/banking/_next/static/chunks/webpack-synthetic.js', CHUNK]);
  assert.equal(gets[0].rsc, '1');
  assert.deepEqual(posts.map((p) => p.body), [
    [{ arrangementId: 'arr-0001-synth', fromDate: '2026-10-01', toDate: '2026-11-20', fileFormat: 'CSV' }],
    [{ arrangementId: 'arr-0002-synth', fromDate: '2026-10-01', toDate: '2026-11-20', fileFormat: 'CSV' }],
  ]);
  assert.equal(posts[0].headers['next-action'], ACTION_ID);
  assert.equal(posts[0].headers.accept, 'text/x-component');
});

test('without a last import, windows of five years back, until one is empty or fails', async () => {
  const windows = [];
  const answer = (failSecond) => withoutStatements(on('POST', STATEMENTS, (body) => {
    const [{ arrangementId, fromDate, toDate }] = JSON.parse(body);
    if (arrangementId !== 'arr-0001-synth') return exported(HEADER);
    windows.push([fromDate, toDate]);
    if (windows.length === 1) return exported(`${HEADER}01/06/2022,Old row,+10.00,+10.00\n`);
    return failSecond ? text('0:{"a":"$@1"}\n1:{"success":false,"error":"busy"}\n') : exported(HEADER);
  }));
  const empty = await runAdapter(DIR, { since: undefined, answer: answer(false) });
  assert.deepEqual(windows, [['2021-11-21', '2026-11-20'], ['2016-11-21', '2021-11-20']]);
  assert.equal(empty.result.outcome, 'complete');
  assert.deepEqual(empty.outputs.transactions.map((t) => t.date), ['2022-06-01']);
  windows.length = 0;
  const failed = await runAdapter(DIR, { since: undefined, answer: answer(true) });
  assert.equal(failed.result.outcome, 'partial');
  assert.deepEqual(failed.result.accounts, [{ account_id: 'arr-0001-synth', reason: 'its export from 2016-11-21 to 2021-11-20 failed; older history not read' }]);
  assert.equal(failed.outputs.transactions.length, 1);
});

test('the windows stop after six, at most', async () => {
  let n = 0;
  await runAdapter(DIR, {
    since: undefined,
    answer: withoutStatements(on('POST', STATEMENTS, () => {
      n += 1;
      return exported(`${HEADER}01/06/2022,Row ${n},+1.00,+${n}.00\n`);
    })),
  });
  assert.equal(n, 12);
});

test('signed out: a refused session, the sign-in page, no answer at all', async () => {
  const cases = [
    on('GET', BANKING, () => text('', 401)),
    on('GET', BANKING, () => text('<!doctype html><title>Log on</title>', 200, 'text/html')),
    on('GET', BANKING, () => { throw new TypeError('blocked'); }),
    on('GET', STATEMENTS, () => text('', 403)),
    on('GET', STATEMENTS, () => text('<html><body>Log on</body></html>', 200, 'text/html')),
    on('POST', STATEMENTS, () => text('', 401)),
    on('POST', STATEMENTS, () => text('<html>Log on</html>', 200, 'text/html')),
    on('POST', STATEMENTS, () => { throw new TypeError('blocked'); }),
  ];
  for (const answer of cases) {
    const report = await runAdapter(DIR, { answer });
    assert.equal(report.result.outcome, 'signed_out', report.result.reason);
  }
});

test('a changed site: no statements page, no action in its scripts, the action refused, another CSV', async () => {
  const cases = [
    [on('GET', STATEMENTS, () => text('gone', 500)), `the statements page is gone (${STATEMENTS} answered 500)`],
    [on('GET', CHUNK, () => text('// nothing here')), "NetBank's scripts no longer name downloadTransactionReport"],
    // A release with another id than the manifest names: never sent (ADR-1009).
    [on('GET', CHUNK, () => text('(0,r.createServerReference)("00aa00aa00aa00aa00aa00aa00aa00aa00aa00aa", r.callServer, void 0, r.findSourceMapURL, "downloadTransactionReport")')),
      "NetBank's release changed its downloadTransactionReport action: the adapter needs an update with its new id"],
    [on('POST', STATEMENTS, () => text('Error: Invalid Server Action')), 'NetBank refused the action downloadTransactionReport'],
    [on('POST', STATEMENTS, () => exported('Date,Narrative,Debit,Credit\n')), 'the transaction export has another header'],
    [on('POST', STATEMENTS, () => exported(`${HEADER}2026-11-01,x,+1.00,+1.00\n`)), 'the transaction export has another date format'],
    [on('POST', STATEMENTS, () => exported(`${HEADER}01/11/2026,x,lots,+1.00\n`)), 'the transaction export has another amount format'],
  ];
  for (const [answer, reason] of cases) {
    const report = await runAdapter(DIR, { answer });
    assert.equal(report.result.outcome, 'site_changed');
    assert.equal(report.result.reason, reason);
  }
});

test("an account's failed export fails that account only; rows without a balance keep it unknown", async () => {
  const report = await runAdapter(DIR, {
    answer: on('POST', STATEMENTS, (body) => {
      const [{ arrangementId }] = JSON.parse(body);
      if (arrangementId === 'arr-0001-synth') return text('', 500);
      return text('0:{"a":"$@1"}\n1:{"success":false}\n');
    }),
  });
  assert.deepEqual(report.result.accounts, [
    { account_id: 'arr-0001-synth', reason: 'its export answered 500' },
    { account_id: 'arr-0002-synth', reason: 'its export answered without data' },
  ]);
  const unknown = await runAdapter(DIR, { answer: on('POST', STATEMENTS, () => exported(`${HEADER}01/11/2026,No balance,-2.00\n02/11/2026,Empty balance,-3.00,\n`)) });
  assert.deepEqual(unknown.outputs.transactions.map((t) => t.canonical_id).slice(0, 2), ['cba_arr-0001_20261102_-300_x', 'cba_arr-0001_20261101_-200_x']);
});

test('an action result referring to rows, and one without a result row', async () => {
  const deep = await runAdapter(DIR, {
    since: SINCE,
    answer: on('POST', STATEMENTS, () => text(`0:{"a":"$@2"}\n2:{"success":true,"data":"$3","note":"$$literal","gone":"$undefined","list":["$4"]}\n3:{"content":"${Buffer.from(`${HEADER}01/11/2026,x,+1.00,+1.00\n`).toString('base64')}"}\n4:7\n`)),
  });
  assert.equal(deep.outputs.transactions.length, 2);
  const nothing = await runAdapter(DIR, { answer: on('POST', STATEMENTS, () => text('0:"$undefined"\n')) });
  assert.deepEqual(nothing.result.accounts.map((a) => a.reason), ['its export answered without data', 'its export answered without data']);
});

test('accounts: kinds by product, names without one, no balance when NetBank gives none; none, no action looked up', async () => {
  const rsc = `0:{"accounts":[${[
    { id: 'a1', accountName: 'Card', productName: 'Low Rate Credit Card', numberHash: 'h' },
    { id: 'a2', accountName: null, productName: 'Home Loan', numberHash: 'h', balances: [] },
    { id: 'a3', accountName: '', numberHash: 'h', balances: [{ amount: 'n/a' }] },
  ].map((a) => JSON.stringify(a)).join(',')}]}\n`;
  const report = await runAdapter(DIR, { answer: (m, url) => (url.pathname === BANKING ? text(rsc) : m === 'POST' ? exported(HEADER) : undefined) });
  assert.deepEqual(report.outputs.accounts.map((a) => [a.name, a.kind, a.currency]), [['Card', 'credit_card', 'AUD'], ['Home Loan', 'loan', 'AUD'], ['Account', 'chequing', 'AUD']]);
  assert.equal(report.outputs.balances, undefined);
  const none = await runAdapter(DIR, { answer: on('GET', BANKING, () => text('0:{"nothing":true}\n')) });
  assert.deepEqual(none.outputs.accounts, []);
  assert.deepEqual(none.requests.map((r) => new URL(r.url).pathname), [BANKING]);
});

test('a page it can\'t read fails the run', async () => {
  const report = await runAdapter(DIR, { answer: on('GET', BANKING, () => text('oops', 500)) });
  assert.equal(report.result.outcome, 'failed');
});
