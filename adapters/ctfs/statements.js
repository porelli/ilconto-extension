// SPDX-License-Identifier: AGPL-3.0-or-later
// CTFS's statement PDFs, read as code (no AI): what ctx.pdf.read(file,
// {layout: 'lines'}) answers, `{pages: [{page, lines: [string]}]}`, turned
// into the statement's period, its transactions and its opening and closing
// balances, each statement checked before any of it is used. Ported from the
// content script's parser (content/ctfs.js, ADR-1003): its period line, its
// sections ("Purchases - Card #...", "Payments received", ended by their
// "Total ..." lines or a "Details of your ..." heading), its transaction
// lines (`Mon D Mon D description amount`, the description going on over
// the lines that follow until one ends in an amount) and its ids. Pure: no
// ctx, no clock. adapter.js holds a copy of this file between its
// "statements.js" markers (an adapter is one file);
// `ILCONTO_BLESS=1 node --test tests/adapter-ctfs-statements.test.mjs`
// writes it, and that test fails while the copy differs.
//
// The checks: the opening balance and every line (interest and fees
// included) must come to the closing balance, and each section's own total,
// where it prints one, to its lines. A statement with neither is refused, as
// is one without its period or with a line dated outside it: the adapter
// fails its account, saying why, and uses none of it. The balance and
// interest lines ("Previous balance", "Interest charges", "Fees", "New
// balance") are modelled, not seen on a real statement: the content script
// read no balances.
/* exported CtfsStatements */
const CtfsStatements = (() => {
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const MONTH = `(${MONTHS.join("|")})`;
  const LINE = new RegExp(`^${MONTH}\\s+(\\d{1,2})\\s+${MONTH}\\s+(\\d{1,2})\\s+(.+)$`);
  // A line's amount ends it, or is followed by text from beside the table
  // (a box in the margin, on the line's baseline, which a reader sorting a
  // page's lines by height appends): words, without a figure of its own.
  const AMOUNT = /(-?)\$?(\d{1,3}(?:,\d{3})*|\d+)\.(\d{2})(?:\s+[A-Za-z](?:(?!\d\.\d{2}).)*)?$/;
  /** A summary line's figure: the first after its label, whatever is beside it. */
  const FIGURE = /(-?)\$?(\d{1,3}(?:,\d{3})*|\d+)\.(\d{2})(?![\d%])/;
  const PERIOD = /For the period:\s*([A-Z][a-z]+)\.? (\d{1,2}), (\d{4}) to ([A-Z][a-z]+)\.? (\d{1,2}), (\d{4})/;
  /** The summary's lines, outside any section: what each is. */
  const SUMMARY = [
    [/^Previous (?:statement )?balance\b/, "opening"],
    [/^New balance\b/, "closing"],
    [/^Interest charges\b/, "INTEREST"],
    [/^Fees\b/, "FEE"],
  ];
  /** A transaction's description ends at these, as the content script's did. */
  const ENDS = ["Total purchases", "Total payments received", "Details of your"];
  /** How many days a posted date may fall outside the period (the content script's five). */
  const SLACK = 5;
  const DAY = 86400000;

  class StatementError extends Error {}

  /** Cents of an amount's match: its sign, its units and its cents. */
  const centsOf = (m) => {
    const cents = Number(m[2].replace(/,/g, "")) * 100 + Number(m[3]);
    return m[1] === "-" ? -cents : cents;
  };

  /** `{desc, cents}` of a line ending in an amount (`-$1,234.56`); cents null without one. */
  function trailing(text) {
    const m = text.match(AMOUNT);
    if (!m) return { desc: text, cents: null };
    return { desc: text.slice(0, m.index).trimEnd(), cents: centsOf(m) };
  }

  /** Days since 1970 of a date, or null when there is no such day. */
  function dayOf(year, month, day) {
    const ms = Date.UTC(year, month - 1, day);
    const d = new Date(ms);
    return d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? ms / DAY : null;
  }

  const ymd = (days) => new Date(days * DAY).toISOString().slice(0, 10);
  const monthOf = (name) => MONTHS.indexOf(name.slice(0, 3)) + 1;
  const money = (cents) => (cents / 100).toFixed(2);

  /** The statement's period, from its "For the period:" line, as days. */
  function periodOf(text) {
    const m = text.match(PERIOD);
    if (!m) return null;
    const start = dayOf(Number(m[3]), monthOf(m[1]), Number(m[2]));
    const end = dayOf(Number(m[6]), monthOf(m[4]), Number(m[5]));
    return start === null || end === null || start > end ? null : { start, end };
  }

  /** A posted `Mon D` within the period (give or take SLACK days), as days. */
  function postedDay(month, day, period) {
    const years = [...new Set([ymd(period.end), ymd(period.start)].map((d) => Number(d.slice(0, 4))))];
    for (const year of years) {
      const days = dayOf(year, monthOf(month), day);
      if (days !== null && days >= period.start - SLACK && days <= period.end + SLACK) return days;
    }
    throw new StatementError(`a line is dated ${month} ${day}, outside its period`);
  }

  /** The statement's lines, `{text, page}`, every page's in order, trimmed, runs of spaces as one. */
  function linesOf(answer) {
    const pages = answer && Array.isArray(answer.pages) ? answer.pages : null;
    if (pages === null || pages.length === 0) throw new StatementError("it read as no pages");
    return pages.flatMap((p, page) => (Array.isArray(p.lines) ? p.lines : []).map((l) => ({ text: String(l).replace(/\s+/g, " ").trim(), page })));
  }

  /** A transaction's id: the content script's (`pdf_<posted>_<merchant>_<cents>`), `_<n>` for its n-th repeat. */
  function idOf(t, seen) {
    const merchant = t.merchant.replace(/[^A-Za-z0-9]/g, "").slice(0, 20).toUpperCase();
    const base = `pdf_${t.postedDate.replace(/-/g, "")}_${merchant}_${Math.abs(t.cents)}`;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}_${n}`;
  }

  /**
   * A statement read: `{period_start, period_end, opening, closing,
   * transactions}`, the balances decimal strings (null when it prints none)
   * and the transactions as CTFS's API gives its own (`type`,
   * `referenceNumber`, `merchant`, `amount`, `postedDate`). Throws a
   * StatementError saying what is wrong, the difference when it doesn't add up.
   */
  function read(answer) {
    const all = linesOf(answer);
    const lines = all.map((l) => l.text);
    const period = periodOf(lines.join("\n"));
    if (period === null) throw new StatementError("it has no statement period");
    const found = [];
    const sections = [];
    const summary = {};
    let section = null;
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      i += 1;
      if (line.startsWith("Purchases - Card #") || line.startsWith("Payments received")) {
        section = { type: line.startsWith("Purchases") ? "PURCHASE" : "PAYMENT", cents: 0, total: null };
        sections.push(section);
        continue;
      }
      if (line.startsWith("Total purchases") || line.startsWith("Total payments received")) {
        if (section !== null) section.total = trailing(line).cents;
        section = null;
        continue;
      }
      if (line.startsWith("Details of your")) {
        section = null;
        continue;
      }
      if (section === null) {
        const known = SUMMARY.find(([re]) => re.test(line));
        const figure = line.match(FIGURE);
        if (known !== undefined && figure !== null) summary[known[1]] = centsOf(figure);
        continue;
      }
      const m = line.match(LINE);
      if (!m) continue;
      let { desc: description, cents } = trailing(m[5]);
      // The description goes on until a line ends in its amount; one ending
      // in an amount after that (a foreign amount) isn't its, nor is the
      // next page's header.
      while (i < lines.length) {
        const next = lines[i];
        if (cents !== null && all[i].page !== all[i - 1].page) break;
        if (next === "" && cents === null) {
          i += 1;
          continue;
        }
        if (next === "" || LINE.test(next) || ENDS.some((p) => next.startsWith(p))) break;
        const more = trailing(next);
        if (more.cents !== null && cents !== null) break;
        i += 1;
        if (more.desc) description += ` ${more.desc}`;
        if (more.cents !== null) {
          cents = more.cents;
          break;
        }
      }
      if (cents === null) throw new StatementError(`a line dated ${m[3]} ${m[4]} has no amount`);
      // A payment is a credit, however the statement prints its sign.
      if (section.type === "PAYMENT") cents = -Math.abs(cents);
      section.cents += cents;
      found.push({ type: section.type, merchant: description.trim(), cents, postedDate: ymd(postedDay(m[3], Number(m[4]), period)) });
    }
    for (const type of ["INTEREST", "FEE"]) {
      if (summary[type]) found.push({ type, merchant: type === "INTEREST" ? "Interest charges" : "Fees", cents: summary[type], postedDate: ymd(period.end) });
    }
    const checked = check(found, sections, summary);
    const seen = new Map();
    return {
      period_start: ymd(period.start),
      period_end: ymd(period.end),
      opening: checked ? money(summary.opening) : null,
      closing: checked ? money(summary.closing) : null,
      transactions: found.map((t) => ({ type: t.type, referenceNumber: idOf(t, seen), merchant: t.merchant, amount: t.cents / 100, postedDate: t.postedDate })),
    };
  }

  /**
   * Throws unless the lines come to the statement's own figures: the
   * balances (answers true), else every section's printed total (false).
   */
  function check(found, sections, summary) {
    const totals = sections.filter((s) => s.total !== null);
    for (const s of totals) {
      // A total may be printed without its sign.
      if (s.cents !== s.total && s.cents !== -s.total) {
        const what = s.type === "PURCHASE" ? "purchases" : "payments";
        throw new StatementError(`its ${what} are ${money(Math.abs(Math.abs(s.cents) - Math.abs(s.total)))} off their printed total`);
      }
    }
    const balanced = summary.opening !== undefined && summary.closing !== undefined;
    if (!balanced) {
      if (totals.length === 0) throw new StatementError("it prints neither its balances nor its totals to check its lines against");
      return false;
    }
    const lines = found.reduce((sum, t) => sum + t.cents, 0);
    const off = summary.opening + lines - summary.closing;
    if (off !== 0) throw new StatementError(`its opening balance and lines are ${money(Math.abs(off))} off its closing balance`);
    return true;
  }

  return { read, StatementError };
})();
