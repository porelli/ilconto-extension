// SPDX-License-Identifier: AGPL-3.0-or-later
// CommBank NetBank (Australia): a Next.js app whose data comes as React
// Server Components (RSC) text. Accounts and balances from the /banking
// page's RSC payload; transactions from the site's own CSV export, a server
// action (a POST with a `next-action` id, a read, declared as a write
// narrowed to that action's id, `server_actions`, ADR-1009) in windows of at
// most five years. The action's id changes with every NetBank release: it is
// read from the statements page's scripts and must be the one the manifest
// names, else the run ends site_changed and the adapter needs an update
// with NetBank's new id (approved again). Ported from content/commbank.js
// (ADR-1003).
//
// History before the CSV's (NetBank's export reaches back to June 2021)
// is in the statement PDFs, from July 2019: listed per financial year on
// the statements page, each answered base64 by a second server action
// (`downloadStatementPDFBase64`, its id declared the same way) and saved as
// a file (`ctx.saveFile`). With the runtime's PDF reader (`ctx.pdf`, the
// `pdf` capability) each statement is read in its cells layout, as the
// content script read it with pdf.js, by code (no OCR, no model): its
// rows become transactions and its opening and closing balances balances.
// Each statement is checked: its opening balance plus its lines must make
// its closing balance, else the statement's account fails with the
// difference and the statement goes to Il Conto as a file instead.
//
// Where both cover a period, the CSV's rows win: statements fill only
// before the CSV's first transaction (as BMO's eStatements fill before its
// API's windows), from the last import, and only when the run reaches back
// before the CSV's start. Statement rows have the ids content/commbank.js
// gave them, the CSV's form (`cba_...`), stable across runs: they are
// dated before the CSV's first row, so never one of its ids. Without a PDF
// reader (no `ctx.pdf`, or a runner answering `pdf_unavailable`, as Il
// Conto's apps and harness do) the statements are saved as files only,
// and the log says so. NetBank's statements page lists only open accounts
// (its accounts group with `isClosedAccountsGroup` false, the operator's
// live run of 2026-11-29): a closed account's (a closed card's) statements
// can't be read there.

const SOURCE = "commbank";
const STATEMENT_SOURCE = "commbank_statement";
const BANK = "CommBank";
const SITE = "https://netbank.web.commbank.com.au";
const STATEMENTS = `${SITE}/banking/accounts/statements`;
const ACTION = "downloadTransactionReport";
const PDF_ACTION = "downloadStatementPDFBase64";
const CSV_HEADER = "Transaction Date|Description|Amount|Balance";
const MAX_WINDOWS = 6;
/** The first day NetBank's CSV export holds: older history is in the statements. */
const CSV_FROM = "2021-06-01";
const DAY = /^\d{4}-\d{2}-\d{2}$/;

class SignedOut extends Error {}
class SiteChanged extends Error {}

const toCents = (s) => Math.round(parseFloat(String(s).replace(/[,+$\s]/g, "")) * 100);
const money = (c) => (c / 100).toFixed(2);
const looksLikeHtml = (text) => /^\s*</.test(text);

function addDays(ymd, n) {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

/** The earliest start NetBank takes for an export ending on `to`: five years. */
function fiveYearsBefore(to) {
  const d = new Date(`${to}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear() - 5, d.getUTCMonth(), d.getUTCDate() + 1)).toISOString().slice(0, 10);
}

/** The bytes of base64 text (an adapter has no `atob`). */
function base64Bytes(text) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = String(text).replace(/[^A-Za-z0-9+/]/g, "");
  const bytes = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    value = (value << 6) | alphabet.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

/**
 * RSC rows: "<id>:<json>\n", and text rows "<id>:T<hex length>,<raw>" with
 * no newline after; the length counts UTF-8 bytes, so it reads bytes.
 */
function parseRsc(text) {
  const bytes = new TextEncoder().encode(text);
  const decoder = new TextDecoder();
  const str = (a, b) => decoder.decode(bytes.subarray(a, b));
  const indexOf = (byte, from) => bytes.indexOf(byte, from);
  const rows = {};
  let i = 0;
  while (i < bytes.length) {
    const colon = indexOf(58, i);
    if (colon < 0) break;
    const id = str(i, colon).trim();
    if (bytes[colon + 1] === 84 && /^T[0-9a-f]+,/.test(str(colon + 1, colon + 12))) {
      const comma = indexOf(44, colon);
      const length = parseInt(str(colon + 2, comma), 16);
      rows[id] = str(comma + 1, comma + 1 + length);
      i = comma + 1 + length;
      continue;
    }
    const newline = indexOf(10, colon);
    const end = newline < 0 ? bytes.length : newline;
    const raw = str(colon + 1, end);
    try {
      rows[id] = JSON.parse(raw);
    } catch {
      rows[id] = raw;
    }
    i = end + 1;
  }
  return rows;
}

/** A server action's result (row 1), its "$<id>" references resolved. */
function rscResult(text) {
  const rows = parseRsc(text);
  const resolve = (v, depth) => {
    if (typeof v === "string") {
      if (v === "$undefined") return undefined;
      if (v.startsWith("$$")) return v.slice(1);
      const m = /^\$@?([0-9a-f]+)$/.exec(v);
      if (m && m[1] in rows && depth < 8) return resolve(rows[m[1]], depth + 1);
      return v;
    }
    if (Array.isArray(v)) return v.map((x) => resolve(x, depth + 1));
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x, depth + 1)]));
    }
    return v;
  };
  return resolve("1" in rows ? rows["1"] : rows["0"]?.a, 0);
}

/** Every object in parsed RSC rows (React trees, props, plain data). */
function objects(rows, wanted) {
  const out = [];
  const walk = (value, depth) => {
    if (depth > 60 || value === null || typeof value !== "object") return;
    if (!Array.isArray(value) && wanted(value)) out.push(value);
    for (const v of Array.isArray(value) ? value : Object.values(value)) walk(v, depth + 1);
  };
  walk(Object.values(rows), 0);
  return out;
}

/** CSV records of fields; newlines inside quotes stay in the field. */
function splitCsv(text) {
  const records = [];
  let rec = [];
  let cur = "";
  let quoted = false;
  const end = () => {
    rec.push(cur);
    cur = "";
    if (rec.some((f) => f.trim() !== "")) records.push(rec);
    rec = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      rec.push(cur);
      cur = "";
    } else if (ch === "\n") end();
    else if (ch !== "\r") cur += ch;
  }
  end();
  return records;
}

/** NetBank's CSV (newest first) as rows, oldest first. */
function parseCsv(text) {
  const records = splitCsv(text);
  if (records.length === 0) return [];
  if (records[0].map((s) => s.trim()).join("|") !== CSV_HEADER) {
    throw new SiteChanged("the transaction export has another header");
  }
  return records.slice(1).map(([date, description, amount, balance]) => {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(date));
    if (!m) throw new SiteChanged("the transaction export has another date format");
    const cents = toCents(amount);
    if (!Number.isFinite(cents)) throw new SiteChanged("the transaction export has another amount format");
    return {
      date: `${m[3]}-${m[2]}-${m[1]}`,
      description: String(description ?? "").replace(/\s*\r?\n\s*/g, " ").trim(),
      amount: cents,
      balance: balance === "" || balance === undefined ? null : toCents(balance),
    };
  }).reverse();
}

// ---------- Statement PDFs: pure, from the reader's cells to rows ----------
//
// Ported from content/commbank.js's parseStatementCells. The table's
// columns come from each page's header line (Date, Transaction, Debit,
// Credit, Balance); amounts are right-aligned, so a debit ends under
// "Debit" and a credit under "Credit". A row's description may wrap over
// several lines and carry over a page break; lines between a break and
// the next page's header (page numbers, account details) are skipped, and
// so is all after the closing balance (the summary block). A row may print
// no date: it is the day of the row before (an account's busy day lists one
// date and many lines). A statement with no closing balance row closes in
// its summary ("Opening balance - Total debits + Total credits = Closing
// balance", then "Nil $debits $credits $closing CR"), which also says its
// opening; an account's first statement opens at `Nil` (0.00), in its
// opening row and its summary. The "Total" line after the summary (counts
// and fees) is no row.

const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const ROW_DATE = /^(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b\s*/;
const AMOUNT = /^\$?[\d,]+\.\d{2}$/;
const BALANCE = /^\$?([\d,]+\.\d{2})\s*(CR|DR)?$/;
/**
 * Left-margin print-control text ("0123.45678.9.1 ZZ... V01.02.03", "*#*"),
 * which a reader may merge into the row's first cell.
 */
const MARGIN_X = 50;
const stripMargin = (t) => t.replace(/^.*?V\d{2}\.\d{2}\.\d{2}/, "").replace(/^\*#\*/, "").trim();
const pad2 = (n) => String(n).padStart(2, "0");

/** The year of "DD Mon" that puts it inside the statement's period, or nearest it. */
function dateInPeriod(day, month, startDate, endDate) {
  const ms = (ymd) => Date.parse(`${ymd}T00:00:00Z`);
  const distance = (iso) => (iso < startDate ? ms(startDate) - ms(iso) : iso > endDate ? ms(iso) - ms(endDate) : 0);
  let best = null;
  for (let y = Number(startDate.slice(0, 4)) - 1; y <= Number(endDate.slice(0, 4)) + 1; y += 1) {
    const iso = `${y}-${pad2(MONTHS[month])}-${pad2(day)}`;
    if (best === null || distance(iso) < distance(best)) best = iso;
  }
  return best;
}

/** "$1,234.56 CR", "$1,234.56" then "CR", "Nil": cents, DR negative; null if none. */
function parseBalance(texts) {
  const t = texts.join(" ").trim();
  if (/^Nil$/i.test(t)) return 0;
  const m = BALANCE.exec(t);
  return m ? toCents(m[1]) * (m[2] === "DR" ? -1 : 1) : null;
}

/**
 * The summary's values ("Nil $0.00 $100.00 $100.00 CR": opening, total
 * debits, total credits, closing) as `{opening, closing}` in cents, or null
 * for a line that isn't them.
 */
function summaryValues(texts) {
  const words = texts.join(" ").split(/\s+/).filter(Boolean);
  const values = [];
  for (const [i, w] of words.entries()) {
    if (/^Nil$/i.test(w)) values.push(0);
    else if (AMOUNT.test(w)) values.push(toCents(w) * (words[i + 1] === "DR" ? -1 : 1));
  }
  return values.length === 4 ? { opening: values[0], closing: values[3] } : null;
}

/** The reader's cells layout (`{pages: [{page, rows: [{y, cells}]}]}`) as lines in order. */
function statementLines(read) {
  if (!read || !Array.isArray(read.pages)) throw new Error("the PDF reader answered no pages");
  return read.pages.flatMap((p) => (Array.isArray(p.rows) ? p.rows : []).map((r) => ({ page: p.page, cells: Array.isArray(r.cells) ? r.cells : [] })));
}

/**
 * A statement's lines (statementLines) for its period `{startDate,
 * endDate}`: `{opening, closing, rows: [{date, description, amount,
 * balance}], errors, warnings}`, in cents.
 */
function parseStatement(lines, period) {
  const out = { opening: null, closing: null, rows: [], errors: [], warnings: [] };
  let cols = null;
  let cur = null;
  let prev = null;
  // The summary's heading seen: its next line says the opening and closing balances.
  let summary = false;
  let summed = null;
  for (const line of lines) {
    const texts = line.cells.map((c) => String(c.text).trim());
    if (summary) {
      summed = summaryValues(texts);
      if (summed !== null) break;
      continue;
    }
    if (texts.some((t) => /^Opening balance$/i.test(t)) && texts.some((t) => /^Closing balance$/i.test(t))) {
      summary = true;
      continue;
    }
    if (cols && line.page !== cols.page) cols.waiting = true;
    const find = (t) => line.cells.find((c) => c.text === t);
    const debit = find("Debit");
    const credit = find("Credit");
    const transaction = find("Transaction");
    const balanceHeader = find("Balance");
    if (debit && credit && transaction && balanceHeader) {
      cols = {
        dateMaxX: transaction.x,
        amountMinX: debit.x - 40,
        split: (debit.end + credit.end) / 2,
        balanceMinX: (credit.end + balanceHeader.x) / 2,
        // A cell starting further right of "Balance" than the heading is
        // wide is beside the table (a box in the margin), never a balance.
        besideX: balanceHeader.end + (balanceHeader.end - balanceHeader.x),
        page: line.page,
      };
      continue;
    }
    if (!cols || cols.waiting) continue;

    const cells = line.cells
      .filter((c) => c.x <= cols.besideX)
      .map((c) => ({ ...c, text: c.x < MARGIN_X ? stripMargin(String(c.text)) : String(c.text) }))
      .filter((c) => c.text);
    const first = cells[0];
    // The fees' and counts' "Total" line: never a row.
    if (first && /^Total\b/i.test(first.text)) continue;
    const dated = first && first.x < cols.dateMaxX ? ROW_DATE.exec(first.text) : null;
    if (dated) cur = { date: dateInPeriod(Number(dated[1]), dated[2], period.startDate, period.endDate), words: [] };
    if (!cur) continue;

    const balanceTexts = [];
    let amount = null;
    for (const [k, c] of cells.entries()) {
      const t = k === 0 && dated ? c.text.replace(ROW_DATE, "") : c.text;
      if (!t) continue;
      if (c.x >= cols.balanceMinX) balanceTexts.push(t);
      else if (c.x >= cols.amountMinX) {
        // Lone "$" or "(" fillers in the empty column are no amount.
        if (AMOUNT.test(t)) amount = toCents(t) * (c.end <= cols.split ? -1 : 1);
      } else cur.words.push(t);
    }
    let balance = balanceTexts.length > 0 ? parseBalance(balanceTexts) : null;
    const description = cur.words.join(" ").replace(/\s+/g, " ").trim();
    // The opening row's "Nil" (an account's first statement), wherever the reader put it.
    if (balance === null && amount === null && /OPENING BALANCE/i.test(description) && texts.some((t) => /^Nil$/i.test(t))) balance = 0;
    if (balance === null && amount === null) continue; // a line of the description

    if (/OPENING BALANCE/i.test(description)) {
      out.opening = balance;
      prev = balance;
      cur = { date: cur.date, words: [] };
      continue;
    }
    if (/CLOSING BALANCE/i.test(description)) {
      out.closing = balance;
      break;
    }
    let row = amount;
    let after = balance;
    if (row === null) {
      if (prev === null) {
        out.errors.push(`${cur.date}: a row without an amount`);
        cur = null;
        continue;
      }
      row = after - prev;
      out.warnings.push(`${cur.date}: amount taken from the balance change`);
    }
    if (after === null) after = prev === null ? null : prev + row;
    if (prev !== null && after !== null && prev + row !== after) {
      out.errors.push(`${cur.date}: its balance doesn't follow from the row before`);
    }
    out.rows.push({ date: cur.date, description, amount: row, balance: after });
    prev = after;
    // The next line without a date is the same day's.
    cur = { date: cur.date, words: [] };
  }
  if (summed !== null) {
    if (out.opening === null) out.opening = summed.opening;
    else if (summed.opening !== out.opening) out.errors.push(`its summary opens at ${money(summed.opening)}, its opening row at ${money(out.opening)}`);
    if (out.closing === null) out.closing = summed.closing;
  }
  if (!cols) out.errors.push("no transaction table found");
  else if (out.opening === null) out.errors.push("no opening balance found");
  else if (out.closing === null) out.errors.push("no closing balance found (the statement is cut short?)");
  return out;
}

/**
 * What is wrong with a parsed statement, or null: opening plus its lines
 * must make its closing balance (the difference said), and each row's
 * balance follow from the one before.
 */
function statementProblem(parsed) {
  if (parsed.opening === null || parsed.closing === null) return parsed.errors[0];
  const made = parsed.rows.reduce((total, r) => total + r.amount, parsed.opening);
  if (made !== parsed.closing) {
    const difference = parsed.closing - made;
    return `its opening balance ${money(parsed.opening)} and its lines make ${money(made)}, its closing balance is ${money(parsed.closing)} (a difference of ${difference > 0 ? "+" : ""}${money(difference)})`;
  }
  return parsed.errors.length > 0 ? parsed.errors[0] : null;
}

// ---------- NetBank ----------

async function getText(ctx, url, headers = {}) {
  let response;
  try {
    response = await ctx.fetch(url, { headers });
  } catch (error) {
    if (error?.name === "Refused") throw error;
    // A request that doesn't complete (its redirect to the sign-in host,
    // blocked; the network down) is the session's, not one account's.
    throw new SignedOut("NetBank didn't answer; its session may have ended");
  }
  if (response.status === 401 || response.status === 403) throw new SignedOut("NetBank refused the session");
  if (!response.ok) throw new Error(`${new URL(url).pathname} answered ${response.status}`);
  return response.text();
}

/** A page's RSC payload, parsed; the sign-in page ends the run. */
async function rscPage(ctx, url) {
  const text = await getText(ctx, url, { rsc: "1" });
  if (looksLikeHtml(text)) throw new SignedOut("NetBank answered with its sign-in page");
  return parseRsc(text);
}

/**
 * The two actions' ids, from the statements page's scripts: the export's
 * (without it the run ends site_changed) and the statements' (`pdf`, or
 * `pdfProblem` saying why not: only the accounts that need statements fail).
 */
async function actionIds(ctx) {
  let html;
  try {
    html = await getText(ctx, STATEMENTS);
  } catch (error) {
    if (error instanceof SignedOut || error?.name === "Refused") throw error;
    throw new SiteChanged(`the statements page is gone (${error.message})`);
  }
  const scripts = [...new Set([...html.matchAll(/["'](\/banking\/_next\/static\/chunks\/[^"']+\.js)["']/g)].map((m) => m[1]))];
  if (scripts.length === 0) throw new SignedOut("the statements page has no scripts: NetBank wants a sign-in");
  // The ids the manifest allows: only those reach NetBank (ADR-1009).
  const declared = ctx.manifest.writes.find((w) => w.url === STATEMENTS).server_actions;
  const found = {};
  for (const script of scripts) {
    const js = await getText(ctx, SITE + script);
    for (const m of js.matchAll(/createServerReference\)?\(\s*["']([0-9a-f]{40,})["'][^)]{0,200}?["']([A-Za-z0-9_]+)["']\s*\)/g)) {
      if (m[2] !== ACTION && m[2] !== PDF_ACTION) continue;
      if (!declared.includes(m[1])) {
        if (m[2] === ACTION) throw new SiteChanged(`NetBank's release changed its ${ACTION} action: the adapter needs an update with its new id`);
        found[PDF_ACTION] ??= null;
        continue;
      }
      found[m[2]] = m[1];
    }
    if (found[ACTION] && found[PDF_ACTION]) break;
  }
  if (!found[ACTION]) throw new SiteChanged(`NetBank's scripts no longer name ${ACTION}`);
  if (found[PDF_ACTION]) return { export: found[ACTION], pdf: found[PDF_ACTION] };
  const pdfProblem = found[PDF_ACTION] === null
    ? `NetBank's release changed its ${PDF_ACTION} action: the adapter needs an update with its new id`
    : `NetBank's scripts no longer name ${PDF_ACTION}`;
  return { export: found[ACTION], pdf: null, pdfProblem };
}

/**
 * A server action's result. A session that ended ends the run; an action
 * NetBank refuses throws `Refusal` (the export's ends the run, the
 * statements' fails its account).
 */
async function callAction(ctx, id, name, args, Refusal) {
  let response;
  try {
    response = await ctx.fetch(STATEMENTS, {
      method: "POST",
      headers: { "next-action": id, accept: "text/x-component", "content-type": "text/plain;charset=UTF-8" },
      body: JSON.stringify([args]),
    });
  } catch (error) {
    if (error?.name === "Refused") throw error;
    throw new SignedOut("NetBank didn't answer; its session may have ended");
  }
  if (response.status === 401 || response.status === 403) throw new SignedOut("NetBank refused the session");
  const text = response.text();
  if (/Invalid Server Action/i.test(text)) throw new Refusal(`NetBank refused the action ${name}`);
  if (looksLikeHtml(text)) throw new SignedOut("NetBank answered with its sign-in page");
  if (!response.ok) throw new Error(`it answered ${response.status}`);
  return rscResult(text);
}

/** One window of the account's export: rows oldest first. */
async function exportWindow(ctx, ids, account, from, to) {
  let result;
  try {
    result = await callAction(ctx, ids.export, ACTION, { arrangementId: account.account_id, fromDate: from, toDate: to, fileFormat: "CSV" }, SiteChanged);
  } catch (error) {
    if (error instanceof SignedOut || error instanceof SiteChanged || error?.name === "Refused") throw error;
    throw new Error(`its export ${error.message.replace(/^it /, "")}`);
  }
  if (!result?.success || typeof result.data?.content !== "string") return null;
  return parseCsv(new TextDecoder().decode(base64Bytes(result.data.content)));
}

/** The account's rows from `since` (or as far as NetBank goes), oldest first. */
async function history(ctx, ids, account, today) {
  let to = today;
  let rows = [];
  for (let window = 0; window < MAX_WINDOWS; window += 1) {
    const earliest = fiveYearsBefore(to);
    const from = ctx.since !== undefined && ctx.since > earliest ? ctx.since : earliest;
    ctx.progress({ message: `${account.name}, ${from.slice(0, 4)} to ${to.slice(0, 4)}`, account_id: account.account_id });
    const chunk = await exportWindow(ctx, ids, account, from, to);
    if (chunk === null) {
      if (window === 0) throw new Error("its export answered without data");
      return { rows, partial: `its export from ${from} to ${to} failed; older history not read` };
    }
    rows = chunk.concat(rows);
    if ((ctx.since !== undefined && from <= ctx.since) || chunk.length === 0) break;
    to = addDays(from, -1);
  }
  return { rows, partial: null };
}

/** Whether statements may hold rows the CSV doesn't: the run reaches before both the CSV's start and its first row. */
const needsStatements = (since, first) => since === undefined || (since < CSV_FROM && (first === undefined || since < first));

/** The account's statements that may hold rows from `since` to before `before`, oldest first. */
async function statementList(ctx, account, before) {
  const lastDay = addDays(before, -1);
  const base = `${STATEMENTS}?accountId=${encodeURIComponent(account.account_id)}`;
  // A statement is listed under the financial year it ends in, so the one
  // covering lastDay can sit in the year after.
  const years = objects(await rscPage(ctx, base), (o) => typeof o.label === "string" && DAY.test(o.value?.dateFrom) && DAY.test(o.value?.dateTo))
    .filter((fy) => fy.value.dateFrom <= addDays(lastDay, 366) && (ctx.since === undefined || fy.value.dateTo >= ctx.since));
  const found = new Map();
  for (const label of new Set(years.map((fy) => fy.label))) {
    const page = await rscPage(ctx, `${base}&financialYear=${encodeURIComponent(label)}`);
    for (const s of objects(page, (o) => typeof o.id === "string" && DAY.test(o.date) && DAY.test(o.startDate))) {
      if (s.startDate <= lastDay && (ctx.since === undefined || s.date >= ctx.since)) found.set(s.id, s);
    }
  }
  return [...found.values()].sort((a, b) => a.startDate.localeCompare(b.startDate));
}

/** A statement's PDF, base64. */
async function statementPdf(ctx, ids, account, statement) {
  const result = await callAction(ctx, ids.pdf, PDF_ACTION, { accountId: account.account_id, statement: { id: statement.id, date: statement.date } }, Error);
  if (!result?.success || typeof result.data?.content !== "string" || result.data.content === "") {
    throw new Error(result?.error ? String(result.error) : "it answered without a file");
  }
  return result.data.content;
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
 * The account's statements before `before` (the CSV's first day, or
 * tomorrow): `{rows, balances, files (those whose rows aren't output),
 * read, reasons, seam (the balance the statements end at before
 * `before`)}`.
 */
async function statements(ctx, reader, ids, account, number, before) {
  const out = { rows: [], balances: [], files: [], read: 0, reasons: [], seam: null };
  const list = await statementList(ctx, account, before);
  if (list.length === 0) {
    ctx.log(`${account.name}: no statements listed before ${before}`);
    return out;
  }
  if (ids.pdf === null) {
    out.reasons.push(`its ${list.length} statements weren't read: ${ids.pdfProblem}`);
    return out;
  }
  const balance = (date, cents) => ({ institution_name: BANK, account_id: account.account_id, source: SOURCE, date, amount: money(cents), currency: account.currency });
  const dated = new Set();
  let closed = null;
  for (const [i, s] of list.entries()) {
    ctx.progress({ message: `${account.name}, statement ${i + 1} of ${list.length}`, account_id: account.account_id });
    let content;
    try {
      content = await statementPdf(ctx, ids, account, s);
    } catch (error) {
      if (error instanceof SignedOut || error?.name === "Refused") throw error;
      out.reasons.push(`its statement ending ${s.date} didn't load (${error.message})`);
      closed = null;
      continue;
    }
    const file = await ctx.saveFile({ name: `commbank-${number}-statement-${s.date}.pdf`, media_type: "application/pdf", base64: content });
    const saved = { account_id: account.account_id, institution_name: BANK, source: STATEMENT_SOURCE, file: file.id, period_start: s.startDate, period_end: s.date };
    let parsed;
    try {
      const answer = await reader.read(file, "cells");
      parsed = answer === null ? null : parseStatement(statementLines(answer), { startDate: s.startDate, endDate: s.date });
    } catch (error) {
      out.reasons.push(`its statement ending ${s.date} couldn't be read (${error.message}): saved as a file`);
      out.files.push(saved);
      closed = null;
      continue;
    }
    if (parsed === null) {
      out.files.push(saved);
      continue;
    }
    const problem = statementProblem(parsed);
    if (problem !== null) {
      out.reasons.push(`its statement ending ${s.date} doesn't add up: ${problem}; saved as a file`);
      out.files.push(saved);
      closed = null;
      continue;
    }
    if (parsed.warnings.length > 0) ctx.log(`${account.name}: statement ending ${s.date}: ${parsed.warnings.length} amounts taken from the balance change`);
    if (closed !== null && parsed.opening !== closed) {
      out.reasons.push(`its statement ending ${s.date} opens at ${money(parsed.opening)}, the one before closed at ${money(closed)}: a statement between them is missing`);
    }
    closed = parsed.closing;
    out.read += 1;
    for (const [date, cents] of [[addDays(s.startDate, -1), parsed.opening], [s.date, parsed.closing]]) {
      if (dated.has(date) || (ctx.since !== undefined && date < ctx.since)) continue;
      dated.add(date);
      out.balances.push(balance(date, cents));
    }
    const kept = parsed.rows.filter((r) => r.date < before);
    out.seam = kept.length > 0 ? kept[kept.length - 1].balance : parsed.opening;
    out.rows.push(...kept.filter((r) => ctx.since === undefined || r.date >= ctx.since));
  }
  return out;
}

/**
 * Import records of `rows`, the CSV's or a statement's, with the ids
 * content/commbank.js gave both (`cba_...`), which Il Conto already holds
 * the rows it imported by (ADR-1003, amended 2026-11-29).
 */
function records(account, rows) {
  const seen = {};
  return rows.map((r) => {
    let id = `cba_${account.account_id.slice(0, 8)}_${r.date.replaceAll("-", "")}_${r.amount}_${r.balance === null ? "x" : r.balance}`;
    seen[id] = (seen[id] ?? 0) + 1;
    if (seen[id] > 1) id += `_${seen[id]}`;
    return {
      canonical_id: id,
      date: r.date,
      account_id: account.account_id,
      activity_type: r.amount < 0 ? "DEBIT" : "CREDIT",
      amount: money(r.amount),
      currency: account.currency,
      status: "posted",
      description: r.description,
      institution_name: BANK,
      source: SOURCE,
    };
  });
}

defineAdapter(async (ctx) => {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const page = await getText(ctx, `${SITE}/banking`, { rsc: "1" });
    if (looksLikeHtml(page)) throw new SignedOut("NetBank answered with its sign-in page");
    const seen = new Set();
    const listed = objects(parseRsc(page), (o) => typeof o.id === "string" && "accountName" in o && "numberHash" in o)
      .filter((a) => !a.isClosed && !seen.has(a.id) && seen.add(a.id));
    const accounts = listed.map((a) => ({
      account_id: a.id,
      institution_name: BANK,
      source: SOURCE,
      name: `${a.accountName || a.productName || "Account"} ${String(a.number ?? "").replace(/\D/g, "").slice(-4)}`.trim(),
      currency: a.balances?.[0]?.currency ?? "AUD",
      kind: /card/i.test(a.productName ?? "") ? "credit_card" : /saver|savings|goal|term/i.test(a.productName ?? "") ? "savings" : /loan|home/i.test(a.productName ?? "") ? "loan" : "chequing",
    }));
    await ctx.output.accounts(accounts);
    const balances = listed.flatMap((a, i) => (typeof a.balances?.[0]?.amount === "number"
      ? [{
        institution_name: BANK,
        account_id: a.id,
        source: SOURCE,
        date: today,
        amount: money(Math.round(a.balances[0].amount * 100)),
        currency: accounts[i].currency,
      }]
      : []));
    if (balances.length > 0) await ctx.output.balances(balances);

    const ids = accounts.length > 0 ? await actionIds(ctx) : null;
    const reader = pdfReader(ctx, null);
    let noReader = 0;
    for (const [done, account] of accounts.entries()) {
      ctx.progress({ done, total: accounts.length });
      let read;
      try {
        read = await history(ctx, ids, account, today);
      } catch (error) {
        if (error instanceof SignedOut || error instanceof SiteChanged) throw error;
        ctx.accountFailed(account.account_id, error.message);
        continue;
      }
      const kept = records(account, read.rows).filter((r) => ctx.since === undefined || r.date >= ctx.since);
      if (kept.length > 0) await ctx.output.transactions(kept);
      ctx.log(`${account.name}: ${kept.length} transactions`);
      const reasons = read.partial === null ? [] : [read.partial];
      // A failed window leaves a gap before the CSV's rows: statements
      // before them wouldn't join, so they wait for a run without it.
      const first = read.rows[0];
      if (read.partial === null && needsStatements(ctx.since, first?.date)) {
        let st;
        try {
          st = await statements(ctx, reader, ids, account, done + 1, first === undefined ? addDays(today, 1) : first.date);
        } catch (error) {
          if (error instanceof SignedOut || error instanceof SiteChanged) throw error;
          st = { rows: [], balances: [], files: [], read: 0, reasons: [`its statements didn't load (${error.message})`], seam: null };
        }
        const rows = records(account, st.rows);
        if (rows.length > 0) await ctx.output.transactions(rows);
        if (st.balances.length > 0) await ctx.output.balances(st.balances);
        if (st.files.length > 0) await ctx.output.statements(st.files);
        if (st.read > 0) ctx.log(`${account.name}: ${rows.length} transactions from ${st.read} statements`);
        if (!reader.on && st.files.length > 0) noReader += st.files.length;
        // The statements must end where the CSV starts.
        if (st.seam !== null && first !== undefined && first.balance !== null && st.seam !== first.balance - first.amount) {
          reasons.push(`its statements end at ${money(st.seam)}, its export starts from ${money(first.balance - first.amount)} on ${first.date}: history between them is missing`);
        }
        reasons.push(...st.reasons);
      }
      if (reasons.length > 0) ctx.accountFailed(account.account_id, reasons.join("; "));
    }
    if (noReader > 0) ctx.log(`this runner reads no PDFs: ${noReader} statements saved as files, their rows not read`);
    ctx.progress({ done: accounts.length, total: accounts.length });
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else if (error instanceof SiteChanged) ctx.status("site_changed", { reason: error.message });
    else throw error;
  }
});
