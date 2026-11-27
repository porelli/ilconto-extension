// SPDX-License-Identifier: AGPL-3.0-or-later
// BMO's eStatement PDFs, read as code (no AI): what ctx.pdf.read(file,
// {layout: 'lines'}) answers, `{pages: [{page, lines: [string]}]}`, turned
// into one account's transactions and its opening and closing balances,
// checked before any of it is used. Ported from the content script's parser
// (content/bmo.js, "eStatement PDF parsing", ADR-1003): its account sections
// (headed by the account number, `0451 7720-118`, a "(cont)" header on the
// next page going on with the same one), its lines (`Mon D description
// amount balance`, a long description wrapping over the lines that follow
// until one ends in the two figures), the year from the statement's date
// (a December line on a January statement is the year before) and the sign
// from the running balance (the PDF's two amount columns, deducted and
// added, read as one). Pure: no ctx, no clock. adapter.js holds a copy of
// this file between its "statements.js" markers (an adapter is one file);
// `ILCONTO_BLESS=1 node --test tests/adapter-bmo-statements.test.mjs`
// writes it, and that test fails while the copy differs.
//
// The checks, where the content script only logged a line whose amount
// wasn't its balance's change and used the change: every line's amount is
// its running balance's change; the lines' deducted and added sums are the
// section's "Closing totals" (its first two figures); and its opening
// balance and lines come to its closing balance, the third figure when the
// totals line prints one. A section without its opening balance or closing
// totals, or with a line that doesn't read, is refused as well: the adapter
// fails the account, saying why and by how much, and uses none of it. The
// totals' order (deducted, then added, then the balance) follows the PDF's
// columns; it is modelled, not seen on a real statement.
/* exported BmoStatements */
const BmoStatements = (() => {
  const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
  const MONEY = "-?[\\d,]+\\.\\d{2}";
  const ACCOUNT = /(\d{4} \d{4}-\d{3})/;
  const AMOUNTS = new RegExp(MONEY, "g");
  const START = /^([A-Z][a-z]{2}) (\d{1,2}) (.*)$/;
  // Text from beside the table (a box in the margin on a line's baseline,
  // which a reader sorting a page's lines by height appends to it): words
  // without a figure of their own, after a line's figures.
  const BESIDE = String.raw`(?:\s+[A-Za-z](?:(?!\d\.\d{2}).)*)?`;
  const TAIL = new RegExp(`(${MONEY}) (${MONEY})${BESIDE}$`);
  // The opening balance is the first figure after its words, the closing totals the figures after theirs.
  const OPENING = new RegExp(`^Opening balance.*?(${MONEY})(?![\\d%])`, "i");
  const TOTALS = new RegExp(`^Closing totals((?: ${MONEY})+)`, "i");
  /** A wrapped line longer than this never ends: it doesn't read. */
  const RUNAWAY = 400;

  class StatementError extends Error {}

  const cents = (text) => Math.round(Number(text.replace(/,/g, "")) * 100);
  const money = (n) => (n / 100).toFixed(2);
  const digits = (text) => String(text).replace(/\D/g, "");

  /** The ISO date of `Mon D` on a statement of `year` and `month`, or null when there is no such day. */
  function dateOf(name, day, year, month) {
    const m = MONTHS[name];
    const y = m > month ? year - 1 : year;
    const date = new Date(Date.UTC(y, m - 1, day));
    return date.getUTCMonth() === m - 1 ? date.toISOString().slice(0, 10) : null;
  }

  /** The day before an ISO date. */
  function dayBefore(date) {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }

  /** The statement's lines, every page's in order, trimmed, runs of spaces as one. */
  function linesOf(answer) {
    const pages = answer && Array.isArray(answer.pages) ? answer.pages : [];
    const lines = pages.flatMap((p) => (p && Array.isArray(p.lines) ? p.lines : []))
      .map((l) => String(l).replace(/\s+/g, " ").trim()).filter((l) => l !== "");
    if (lines.length === 0) throw new StatementError("it holds no text");
    return lines;
  }

  /** Every account section of the statement, by account number: {opening, balance, lines, totals, problem}. */
  function sectionsOf(lines, year, month) {
    const sections = new Map();
    let section = null;
    let pending = null;
    const fail = (problem) => {
      if (section.problem === null) section.problem = problem;
    };
    const unread = () => {
      if (pending !== null) fail(`its line of ${pending.date} doesn't read`);
      pending = null;
    };
    /** Ends the pending line when its text ends in an amount and a balance. */
    const finish = () => {
      const t = pending.text.match(TAIL);
      if (!t) return false;
      const amount = Math.abs(cents(t[1]));
      const balance = cents(t[2]);
      const description = pending.text.slice(0, t.index).trim();
      if (section.balance === null) {
        fail(`its line of ${pending.date} comes before its opening balance`);
      } else {
        const change = balance - section.balance;
        if (Math.abs(change) !== amount) {
          fail(`its line of ${pending.date} is ${money(amount)} but its balance moved ${money(Math.abs(change))} (a difference of ${money(Math.abs(Math.abs(change) - amount))})`);
        }
        section.lines.push({ date: pending.date, description, cents: change });
      }
      section.balance = balance;
      pending = null;
      return true;
    };

    for (const line of lines) {
      const a = line.match(ACCOUNT);
      if (a && line.replace(ACCOUNT, "").match(AMOUNTS) === null) {
        // A header: its account's section, a new one or the same going on
        // ("(cont)" on the next page), its running balance kept.
        unread();
        const key = digits(a[1]);
        if (!sections.has(key)) sections.set(key, { opening: null, balance: null, lines: [], totals: null, problem: null });
        section = sections.get(key);
        continue;
      }
      if (section === null) continue;
      if (pending !== null) {
        pending.text += ` ${line}`;
        if (!finish() && pending.text.length > RUNAWAY) unread();
        continue;
      }
      const m = line.match(START);
      if (!m || MONTHS[m[1]] === undefined) continue;
      const date = dateOf(m[1], Number(m[2]), year, month);
      if (date === null) {
        fail(`it has a line dated ${m[1]} ${m[2]}, a day there is none`);
        continue;
      }
      const rest = m[3];
      if (/^Opening balance/i.test(rest)) {
        const o = rest.match(OPENING);
        if (o === null) fail("its opening balance doesn't read");
        else {
          section.opening = { date, cents: cents(o[1]) };
          section.balance = section.opening.cents;
        }
        continue;
      }
      if (/^Closing totals/i.test(rest)) {
        const figures = ((rest.match(TOTALS) || [""])[0].match(AMOUNTS) || []).map(cents);
        if (figures.length < 2) fail("its closing totals don't read");
        else section.totals = { date, deducted: figures[0], added: figures[1], closing: figures.length > 2 ? figures[2] : null };
        continue;
      }
      pending = { date, text: rest };
      finish();
    }
    unread();
    return sections;
  }

  /** Throws unless the section adds up: its lines to its totals, its opening balance and lines to its closing one. */
  function check(section) {
    if (section.problem !== null) throw new StatementError(section.problem);
    if (section.opening === null) throw new StatementError("it has no opening balance");
    if (section.totals === null) throw new StatementError("it has no closing totals");
    const deducted = section.lines.reduce((sum, l) => sum + (l.cents < 0 ? -l.cents : 0), 0);
    const added = section.lines.reduce((sum, l) => sum + (l.cents > 0 ? l.cents : 0), 0);
    for (const [what, lines, total] of [["deduct", deducted, section.totals.deducted], ["add", added, section.totals.added]]) {
      if (lines !== total) {
        throw new StatementError(`its lines ${what} ${money(lines)}, its closing totals ${money(total)} (a difference of ${money(Math.abs(lines - total))})`);
      }
    }
    const closing = section.opening.cents + added - deducted;
    if (section.totals.closing !== null && closing !== section.totals.closing) {
      throw new StatementError(`its opening balance and lines come to ${money(closing)}, its closing balance is ${money(section.totals.closing)} (a difference of ${money(Math.abs(closing - section.totals.closing))})`);
    }
    return closing;
  }

  /**
   * `account`'s part of a statement dated `date` (ISO): `{opening, closing,
   * transactions}`, the balances `{date, cents}` (the opening one as of the
   * day before its line, the closing one of its totals' day) and the
   * transactions `{date, description, cents}` in the statement's order.
   * Throws a StatementError saying what is wrong, the difference when it
   * doesn't add up.
   */
  function read(answer, date, account) {
    const sections = sectionsOf(linesOf(answer), Number(date.slice(0, 4)), Number(date.slice(5, 7)));
    const section = sections.get(digits(account));
    if (section === undefined) throw new StatementError("it holds no section for the account");
    const closing = check(section);
    return {
      opening: { date: dayBefore(section.opening.date), cents: section.opening.cents },
      closing: { date: section.totals.date, cents: closing },
      transactions: section.lines,
    };
  }

  return { read, StatementError };
})();
