// SPDX-License-Identifier: AGPL-3.0-or-later
// CTFS (www.ctfs.com, Canadian Tire's Triangle cards): the cards from the
// person's profile, each card's posted, pending and statemented
// transactions, and its statements, which CTFS sends base64 inside JSON,
// saved as files from those bytes (`ctx.saveFile`, ADR-1009). Every call is
// a POST naming the card by the `transientReference` the profile gives
// (per session), with the app's `csrftoken` header: the value of the site's
// own `csrftoken` cookie, which the adapter reads (`read_cookie`, Il Conto's
// ADR-1246) as the content script did, never logging or outputting it.
// Ported from the extension's content/ctfs.js (ADR-1003): the same records,
// ids (`ctfs_<referenceNumber>`) and source. A purchase's or refund's
// record also says where it was paid (`place`, "<merchantCity>,
// <merchantStateProv>"), when CTFS gives both (1.3.0).
//
// The app sends the cookie's value as its `csrftoken` header (the
// operator's check of the live site, 2026-12-02, values never printed);
// in the run's tab, a copy of the person's, the app makes no call of its
// own (its session storage holds its answers), so a captured header never
// comes (1.1.0 and 1.2.0 sent `undefined` and ended signed out). Without the
// cookie the run sends nothing and ends signed out: CTFS sets it when the
// person signs in (ADR-1003, "CTFS takes its csrftoken from its cookie").
//
// The profile is the one CTFS's app keeps in the tab's sessionStorage under
// `profile` once the person opened their Account Summary: its
// retrieveProfile answer, `registeredCards`, each with its masked number and
// its `transientReference` (the operator's check of the live site, key names
// only, 2026-12-02). The adapter reads it (`read_storage`) instead of calling
// `POST /bank/v1/profile/retrieveProfile` itself, a read Il Conto's
// read-only rules refuse for its word `profile` (ADR-1003, "CTFS reads its
// cards from session storage"). It checks the profile's shape and never
// logs a value of it: a tab without it (a new tab, or one that never showed
// the Account Summary) ends failed, asking for the Account Summary; one
// that isn't as the app keeps it ends as a changed site, saying what is
// wrong. A signed-out session holds no profile either; only CTFS's own
// answers (401, 403 or its sign-in page) end the run signed out.
//
// Each statement is also read, as the content script read it with pdf.js
// (`pdf` capability, `ctx.pdf.read(file, {layout: "lines"})`, the parser in
// statements.js, copied below): its rows, ids `ctfs_pdf_<posted>_<merchant>_
// <cents>` (the content script's, `_<n>` for a repeat), never an API row's,
// and its opening and closing balances. A statement whose lines don't come
// to its own balances or totals, or that can't be read, fails its card's
// account, saying why; the rest of the run goes on. The API's rows win
// where both cover a period: a statement's rows are kept only before the
// first transaction the API gave the card (all of them when it gave none),
// as BMO's statements fill only before its API's first (ADR-1003). Without
// a PDF reader (no `ctx.pdf`, or a runner that answers `pdf_unavailable`, as
// Il Conto's apps and harness do) the statements go to Il Conto as files
// only, as before, and the log says so.

const ORIGIN = "https://www.ctfs.com";
const BANK = "CTFS";
const SOURCE = "ctfs";
/** What the log says once when the run reads no PDFs. */
const NO_READER = "this runner reads no PDFs: the statements go to Il Conto as files only, their rows unread";
/** A billing (statement) date D covers about the 35 days before it. */
const CYCLE_DAYS = 35;
/** Where CTFS's app keeps the profile (its sessionStorage key). */
const PROFILE_KEY = "profile";
/** The site's cookie its app sends back as the `csrftoken` header. */
const CSRF_COOKIE = "csrftoken";
/** What a run without the profile asks the person to do. */
const OPEN_SUMMARY = "Open your Account Summary on CTFS, then run again";
/** A masked card number: mask characters and digits, at least four masked, ending in its last four. */
const MASKED = /^(?=(?:[^*Xx•]*[*Xx•]){4})[0-9*Xx• -]*\d{4}$/;

class SignedOut extends Error {}

function addDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The card's last four digits, never more. */
const last4 = (masked) => masked.replace(/\D/g, "").slice(-4);

/**
 * The cards of the profile CTFS's app keeps (`raw`, its sessionStorage
 * text): `{cards}`, each with a `transientReference` and a masked number,
 * or `{problem}` saying what isn't as the app keeps it, never a value.
 */
function profileCards(raw) {
  let profile;
  try {
    profile = JSON.parse(raw);
  } catch {
    return { problem: "isn't JSON" };
  }
  const cards = profile !== null && typeof profile === "object" ? profile.registeredCards : undefined;
  if (!Array.isArray(cards) || cards.length === 0) return { problem: "lists no registeredCards" };
  for (const [i, card] of cards.entries()) {
    const which = `its card ${i + 1} of ${cards.length}`;
    if (card === null || typeof card !== "object") return { problem: `${which} isn't a card` };
    if (typeof card.transientReference !== "string" || card.transientReference.trim() === "") return { problem: `${which} has no transientReference` };
    if (typeof card.maskedCardNbr !== "string" || !MASKED.test(card.maskedCardNbr)) return { problem: `${which} has no masked card number` };
  }
  return { cards };
}

function api(csrf) {
  return async (ctx, path, body) => {
    const response = await ctx.fetch(`${ORIGIN}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json;charset=UTF-8",
        accept: "application/json, text/plain, */*",
        csrftoken: csrf,
        "csrf-token": "undefined",
      },
      body: body === undefined ? "" : body,
    });
    if (response.status === 401 || response.status === 403) throw new SignedOut("CTFS wants you to sign in");
    if (!response.ok) throw new Error(`${path.split("/").pop()} answered ${response.status}`);
    const text = response.text();
    if (/^\s*</.test(text)) throw new SignedOut("CTFS answered with its sign-in page");
    return JSON.parse(text);
  };
}

/** A statement's balance (what the card owes, positive) as Il Conto's card balance: negated. */
function owed(amount) {
  const text = String(amount);
  if (Number(text) === 0) return text;
  return text.startsWith("-") ? text.slice(1) : `-${text}`;
}

function record(txn, account, pending) {
  const types = { PURCHASE: "PURCHASE", PAYMENT: "PAYMENT", RETURN: "REFUND", CREDIT_ADJUSTMENT: "REFUND" };
  const type = String(txn.type || "");
  const merchant = String(txn.merchant || "").trim();
  const city = txn.merchantCity || "";
  const state = txn.merchantStateProv || "";
  let description = merchant;
  if (type === "PAYMENT" && city) description = `${merchant} ${city}`;
  else if (type !== "PAYMENT" && city && state) description = `${merchant} (${city}, ${state})`;
  // Where a card purchase (or its refund) was paid, as CTFS states it: its
  // merchantCity and merchantStateProv, only when it gives both. A
  // payment's city is its channel ("WEB"), never a place; CTFS states no
  // country, and none is guessed from the province.
  const where = [city, state].map((p) => String(p).trim());
  const place = type !== "PAYMENT" && where.every(Boolean) ? where.join(", ") : null;
  return {
    canonical_id: `ctfs_${txn.referenceNumber}`,
    date: String(txn.postedDate || txn.tranDate || "").slice(0, 10),
    account_id: account.account_id,
    activity_type: types[type] || type,
    sub_type: type || null,
    // CTFS signs as a card statement does (a purchase positive, a payment
    // negative); Il Conto's card accounts are the other way round.
    amount: (-(Number(txn.amount) || 0) || 0).toFixed(2),
    currency: "CAD",
    status: pending ? "pending" : "posted",
    description,
    institution_name: BANK,
    source: SOURCE,
    ...(place === null ? {} : { place }),
  };
}

/**
 * One card's transactions and statements since `since`: `{records,
 * statements, problems}`. A category or a billing period that fails is a
 * problem; the rest still comes.
 */
async function readCard(ctx, post, card, account, since, saved) {
  const reference = card.transientReference;
  const problems = [];
  const rows = [];
  const category = async (name, statementDate) => {
    const body = { category: name, transientReference: reference, ...(statementDate === undefined ? {} : { statementDate }) };
    const answer = await post(ctx, "/dash/v1/account/retrieveTransactions", body);
    return answer.transactions || [];
  };
  for (const [name, pending] of [["POSTED", false], ["AUTHORIZED", true]]) {
    try {
      rows.push(...(await category(name)).map((t) => ({ t, pending })));
    } catch (error) {
      if (error instanceof SignedOut) throw error;
      problems.push(`its ${name.toLowerCase()} transactions didn't load (${error.message})`);
    }
  }
  // The billing dates whose period reaches `since`: each one's statemented
  // transactions, and its statement.
  let dates = [];
  try {
    const answer = await post(ctx, "/dash/v1/account/retrieveBillingDates", { transientReference: reference });
    // A period ends on its date: one ending before `since` has nothing new.
    dates = (answer.dates || []).map((d) => String(d).slice(0, 10)).filter((d) => since === undefined || d >= since);
  } catch (error) {
    if (error instanceof SignedOut) throw error;
    problems.push(`its billing dates didn't load (${error.message})`);
  }
  const statements = [];
  const read = [];
  for (const [i, date] of dates.entries()) {
    ctx.progress({ message: `Statement ${i + 1} of ${dates.length}`, account_id: account.account_id, done: i, total: dates.length });
    try {
      rows.push(...(await category("STATEMENTED", date)).map((t) => ({ t, pending: false })));
    } catch (error) {
      if (error instanceof SignedOut) throw error;
      problems.push(`its statemented transactions of ${date} didn't load (${error.message})`);
    }
    let pdf;
    try {
      pdf = await post(ctx, "/dash/v1/account/retrieveStatement", { transientReference: reference, statementDate: date });
    } catch (error) {
      if (error instanceof SignedOut) throw error;
      problems.push(`its statement of ${date} didn't load (${error.message})`);
      continue;
    }
    if (typeof pdf.data !== "string" || pdf.data === "") {
      ctx.log(`no statement for the billing date ${i + 1} of ${dates.length}`);
      continue;
    }
    saved.count += 1;
    const file = await ctx.saveFile({ name: `ctfs-statement-${saved.count}-${date}.pdf`, media_type: "application/pdf", base64: pdf.data });
    const statement = await readStatement(saved.reader, file, date, problems);
    if (statement !== null) read.push({ ...statement, billing: date });
    statements.push({
      account_id: account.account_id,
      institution_name: BANK,
      source: SOURCE,
      file: file.id,
      period_start: statement === null ? addDays(date, -CYCLE_DAYS + 1) : statement.period_start,
      period_end: statement === null ? date : statement.period_end,
    });
  }
  // A row can come in two categories (pending, then posted or statemented).
  const seen = new Set();
  const api = rows
    .filter(({ t }) => t.referenceNumber && !seen.has(t.referenceNumber) && seen.add(t.referenceNumber))
    .map(({ t, pending }) => record(t, account, pending));
  // The statements' rows fill only before the API's first.
  const first = api.map((r) => r.date).filter(Boolean).sort()[0];
  const filled = read.flatMap((s) => s.transactions.map((t) => record(t, account, false)))
    .filter((r) => first === undefined || r.date < first);
  const records = [...api, ...filled].filter((r) => since === undefined || r.date >= since);
  // On a full run, the earliest billing date's statement, read, starts the
  // card's history: its opening balance is marked so (ADR-1052).
  const earliest = since === undefined ? [...dates].sort()[0] : undefined;
  const balances = read.filter((s) => s.opening !== null).flatMap((s) => [
    [addDays(s.period_start, -1), s.opening, s.billing === earliest],
    [s.period_end, s.closing, false],
  ]).map(([date, amount, opening]) => ({ institution_name: BANK, account_id: account.account_id, source: SOURCE, date, amount: owed(amount), currency: "CAD", ...(opening ? { opening: true } : {}) }));
  return { records, statements, balances, problems };
}

/**
 * The run's PDF reader, `read(file, layout)`: `ctx.pdf.read`'s answer, or
 * null when the run has none (a runtime without `ctx.pdf`, or a runner
 * answering `pdf_unavailable`, as Il Conto's apps and harness do), the
 * statements then saved as files only; `note` (if any) is logged once then.
 */
function pdfReader(ctx, note) {
  const tell = () => {
    if (note !== null) ctx.log(note);
  };
  const reader = {
    on: ctx.pdf !== undefined,
    async read(file, layout) {
      if (!reader.on) return null;
      try {
        return await ctx.pdf.read(file, { layout });
      } catch (error) {
        if (error?.code !== "pdf_unavailable") throw error;
        reader.on = false;
        tell();
        return null;
      }
    },
  };
  if (!reader.on) tell();
  return reader;
}

/**
 * The statement saved as `file` (of the billing date `date`), read with
 * `reader` and checked (statements.js), or null: with why in `problems`,
 * or unread when the run has no PDF reader.
 */
async function readStatement(reader, file, date, problems) {
  try {
    const answer = await reader.read(file, "lines");
    return answer === null ? null : CtfsStatements.read(answer);
  } catch (error) {
    if (error instanceof CtfsStatements.StatementError) problems.push(`its statement of ${date} isn't used: ${error.message}`);
    else problems.push(`its statement of ${date} couldn't be read (${error.message})`);
    return null;
  }
}

// ---- statements.js, copied: edit it there (ILCONTO_BLESS=1 node --test tests/adapter-ctfs-statements.test.mjs copies it) ----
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
// ---- end of statements.js ----

defineAdapter(async (ctx) => {
  // The cards, from the profile the app keeps in this tab's session.
  const raw = await ctx.storage.get(PROFILE_KEY);
  if (raw === null) {
    ctx.log("CTFS's profile isn't in this tab's session storage");
    ctx.status("failed", { reason: OPEN_SUMMARY });
    return;
  }
  const { cards, problem } = profileCards(raw);
  if (cards === undefined) {
    ctx.log(`CTFS's profile in session storage ${problem}`);
    ctx.status("site_changed", { reason: `${OPEN_SUMMARY} (CTFS's profile in this tab ${problem})` });
    return;
  }
  // The app's CSRF header is its `csrftoken` cookie's value, as the
  // content script read it. Without one CTFS answers nothing: nothing is
  // sent, and signing in again sets it.
  const csrf = await ctx.cookies.get(CSRF_COOKIE);
  if (csrf === null || csrf === "") {
    ctx.log("CTFS's csrftoken cookie isn't set in this tab: nothing was sent");
    ctx.status("signed_out", { reason: "CTFS's csrftoken cookie isn't set: sign in to CTFS again, then run again" });
    return;
  }
  const post = api(csrf);
  try {
    const listed = cards.map((card) => {
      const digits = last4(card.maskedCardNbr);
      return {
        card,
        account: {
          account_id: digits,
          institution_name: BANK,
          source: SOURCE,
          name: `Mastercard (****${digits})`,
          currency: "CAD",
          kind: "credit_card",
        },
      };
    });
    await ctx.output.accounts(listed.map((l) => l.account));
    const saved = { count: 0, reader: pdfReader(ctx, NO_READER) };
    for (const [done, { card, account }] of listed.entries()) {
      ctx.progress({ message: `Card ${done + 1} of ${listed.length}`, done, total: listed.length });
      const read = await readCard(ctx, post, card, account, ctx.since, saved);
      if (read.records.length > 0) await ctx.output.transactions(read.records);
      if (read.statements.length > 0) await ctx.output.statements(read.statements);
      if (read.balances.length > 0) await ctx.output.balances(read.balances);
      if (read.problems.length > 0) ctx.accountFailed(account.account_id, read.problems.join("; "));
    }
    ctx.progress({ done: listed.length, total: listed.length });
  } catch (error) {
    if (!(error instanceof SignedOut)) throw error;
    ctx.status("signed_out", { reason: error.message });
  }
});
