// BMO's eStatement reader (adapters/bmo/statements.js, ADR-1003): the
// account sections, lines and balances of the lines ctx.pdf.read answers,
// each section checked, on synthetic statements (tests/fixtures/bmo-statements.mjs) only;
// and adapter.js's copy of it, which ILCONTO_BLESS=1 rewrites.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { STATEMENTS } from './fixtures/bmo-statements.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MODULE = path.join(ROOT, 'adapters/bmo/statements.js');
const ADAPTER = path.join(ROOT, 'adapters/bmo/adapter.js');
const START = '/* node:coverage disable */\n';
const END = '/* node:coverage enable */\n// End of statements.js.\n';

const source = fs.readFileSync(MODULE, 'utf8');
// Named for the coverage report: the lines are statements.js's own.
const { read, StatementError } = vm.compileFunction(`${source}\nreturn BmoStatements;`, [], { filename: MODULE })();
const fixture = (date) => structuredClone(STATEMENTS[date]);
const CHEQUING = '0451 7720-118';
const SAVINGS = '0451 9903-604';
/** A statement of one page: an account's header, then `lines`. */
const page = (...lines) => ({ pages: [{ page: 1, lines: [`Primary Chequing Account # ${CHEQUING}`, ...lines] }] });
const refused = (answer, message, date = '2026-02-15', account = CHEQUING) => assert.throws(() => read(answer, date, account), (error) => {
  assert.ok(error instanceof StatementError);
  assert.equal(error.message, message);
  return true;
});

test('adapter.js holds statements.js as it is, between its markers', () => {
  const adapter = fs.readFileSync(ADAPTER, 'utf8');
  const from = adapter.indexOf(START);
  const to = adapter.indexOf(END);
  assert.ok(from > 0 && to > from, 'the markers are there');
  const copy = adapter.slice(from + START.length, to);
  if (process.env.ILCONTO_BLESS === '1' && copy !== source) {
    fs.writeFileSync(ADAPTER, adapter.slice(0, from + START.length) + source + adapter.slice(to));
    return;
  }
  assert.equal(copy, source, 'rerun with ILCONTO_BLESS=1 to copy it');
});

test('a statement of two accounts: each its own lines, a December line on a January statement the year before', () => {
  const january = fixture('2026-01-15');
  assert.deepEqual(read(january, '2026-01-15', CHEQUING), {
    opening: { date: '2025-12-15', cents: 231645 },
    closing: { date: '2026-01-15', cents: 282190 },
    transactions: [
      { date: '2025-12-18', description: 'INTERAC e-Transfer Received', cents: 65000 },
      { date: '2025-12-24', description: 'POS Purchase OSPREY BAKERY', cents: -4820 },
      { date: '2025-12-29', description: 'Pre-Authorized Payment HARBOURLIGHT HYDRO BPY/FAC', cents: -9235 },
      { date: '2026-01-02', description: 'Monthly Plan Fee', cents: -400 },
    ],
  });
  assert.deepEqual(read(january, '2026-01-15', '04519903604'), {
    opening: { date: '2025-12-15', cents: 100000 },
    closing: { date: '2026-01-15', cents: 78874 },
    transactions: [
      { date: '2025-12-31', description: 'Interest', cents: 84 },
      { date: '2026-01-05', description: 'Transfer to Chequing', cents: -20000 },
      { date: '2026-01-08', description: 'POS Purchase OSPREY BAKERY', cents: -1210 },
    ],
  });
});

test('a box beside the rows, which a reader sorting by height puts among them, changes nothing', () => {
  // Its lines on the header's, the balances' and rows' baselines, after their figures, and between rows.
  const january = fixture('2026-01-15');
  const lines = january.pages[0].lines;
  const beside = (i, text) => { lines[i] = `${lines[i]} ${text}`; };
  beside(4, 'Statement date Jan 15');
  beside(6, 'Overdraft limit $500.00');
  beside(7, 'Questions? Call 1-877-225-5266');
  beside(8, 'Plan: Performance');
  beside(11, 'Transit 00451');
  beside(13, 'Overdraft limit 500.00');
  lines.splice(8, 0, 'Your branch: Harbourfront');
  assert.deepEqual(read(january, '2026-01-15', CHEQUING), read(fixture('2026-01-15'), '2026-01-15', CHEQUING));
});

test('a section going on over a page keeps its balance; equal lines are both kept', () => {
  const savings = read(fixture('2026-02-15'), '2026-02-15', SAVINGS);
  assert.deepEqual(savings.closing, { date: '2026-02-15', cents: 100054 });
  assert.deepEqual(savings.transactions.map((t) => [t.date, t.description, t.cents]), [
    ['2026-01-22', 'POS Purchase OSPREY BAKERY', -1210],
    ['2026-01-22', 'POS Purchase OSPREY BAKERY', -1210],
    ['2026-02-02', 'Deposit from Chequing', 30000],
    ['2026-02-10', 'Pre-Authorized Payment HARBOURLIGHT HYDRO BPY/FAC', -6400],
  ]);
  // Back to an account after another's section: its running balance goes on.
  const back = {
    pages: [{
      page: 1,
      lines: [
        `Chequing # ${CHEQUING}`, 'Feb 1 Opening balance 10.00', 'Feb 2 Coffee 1.00 9.00',
        `Savings # ${SAVINGS}`, 'Feb 1 Opening balance 5.00', 'Feb 15 Closing totals 0.00 0.00',
        `Chequing # ${CHEQUING} (cont)`, 'Feb 3 Refund   2.50    11.50', 'Feb 15 Closing totals 1.00 2.50 11.50',
      ],
    }],
  };
  assert.deepEqual(read(back, '2026-02-15', CHEQUING).transactions.map((t) => t.cents), [-100, 250]);
  assert.deepEqual(read(back, '2026-02-15', SAVINGS), { opening: { date: '2026-01-31', cents: 500 }, closing: { date: '2026-02-15', cents: 500 }, transactions: [] });
});

test('lines before any account, and dated words that are no month, are not lines', () => {
  const answer = page('Feb 1 Opening balance 10.00', 'Fob 2 Not a month 1.00 9.00', 'Feb 15 Closing totals 0.00 0.00 10.00');
  answer.pages.unshift({ page: 0, lines: ['Feb 1 Before any account 1.00 2.00', '   '] }, { page: 0.5 });
  assert.deepEqual(read(answer, '2026-02-15', CHEQUING).transactions, []);
});

test('a statement that holds no text, or no section for the account', () => {
  for (const answer of [null, {}, { pages: [] }, { pages: [{ page: 1, lines: ['  ', ''] }] }]) refused(answer, 'it holds no text');
  refused(fixture('2026-02-15'), 'it holds no section for the account', '2026-02-15', '0451 0000-000');
});

test('a section that doesn\'t read, or lacks its balances, is refused', () => {
  refused(page('Feb 2 Coffee 1.00 9.00', 'Feb 15 Closing totals 1.00 0.00'), 'its line of 2026-02-02 comes before its opening balance');
  refused(page('Feb 1 Opening balance n/a', 'Feb 15 Closing totals 0.00 0.00'), "its opening balance doesn't read");
  refused(page('Feb 1 Opening balance 10.00', 'Feb 15 Closing totals 1.00'), "its closing totals don't read");
  refused(page('Feb 15 Closing totals 0.00 0.00'), 'it has no opening balance');
  refused(page('Feb 1 Opening balance 10.00', 'Feb 2 Coffee 1.00 9.00'), 'it has no closing totals');
  refused(page('Feb 1 Opening balance 10.00', 'Feb 30 Coffee 1.00 9.00', 'Feb 15 Closing totals 0.00 0.00'), 'it has a line dated Feb 30, a day there is none');
  // A wrapped line ended by the next header, by the end, or never.
  refused(page('Feb 1 Opening balance 10.00', 'Feb 2 Coffee', `Savings # ${SAVINGS}`), "its line of 2026-02-02 doesn't read");
  refused(page('Feb 1 Opening balance 10.00', 'Feb 2 Coffee'), "its line of 2026-02-02 doesn't read");
  refused(page('Feb 1 Opening balance 10.00', 'Feb 2 Coffee', ...Array(50).fill('and more of its description'), 'Feb 3 Tea 1.00 9.00'), "its line of 2026-02-02 doesn't read");
  // The first problem is the one said.
  refused(page('Feb 2 Coffee 1.00 9.00', 'Feb 3 Tea 1.00 8.00'), 'its line of 2026-02-02 comes before its opening balance');
});

test('a section that doesn\'t add up is refused with the difference', () => {
  refused(page('Feb 1 Opening balance 10.00', 'Feb 2 Coffee 1.00 8.50', 'Feb 15 Closing totals 1.50 0.00'), 'its line of 2026-02-02 is 1.00 but its balance moved 1.50 (a difference of 0.50)');
  refused(page('Feb 1 Opening balance 10.00', 'Feb 2 Coffee 1.00 9.00', 'Feb 15 Closing totals 1.25 0.00'), 'its lines deduct 1.00, its closing totals 1.25 (a difference of 0.25)');
  refused(page('Feb 1 Opening balance 10.00', 'Feb 2 Refund 2.00 12.00', 'Feb 15 Closing totals 0.00 3.00'), 'its lines add 2.00, its closing totals 3.00 (a difference of 1.00)');
  refused(page('Feb 1 Opening balance 10.00', 'Feb 2 Refund 2.00 12.00', 'Feb 15 Closing totals 0.00 2.00 12.75'), 'its opening balance and lines come to 12.00, its closing balance is 12.75 (a difference of 0.75)');
  // Signs as printed don't matter: the balance gives them.
  assert.deepEqual(read(page('Feb 1 Opening balance -10.00', 'Feb 2 Refund -2.00 -8.00', 'Feb 15 Closing totals 0.00 2.00 -8.00'), '2026-02-15', CHEQUING).closing.cents, -800);
});
