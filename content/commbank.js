// Content script — CommBank NetBank (Australia) client
// SPDX-License-Identifier: AGPL-3.0-or-later
// Loaded only on netbank.web.commbank.com.au. NetBank is a Next.js app: data
// comes from server actions (POST with a `next-action` id) answering in React
// Server Components (RSC) text. Recent history uses the site's own CSV export
// (back to 2021-06-01); older history comes from statement PDFs (back to
// July 2019). Nothing here writes to NetBank.
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
  const CSV_HEADER = ['Transaction Date', 'Description', 'Amount', 'Balance'];
  const toCents = (s) => Math.round(parseFloat(String(s).replace(/[,+$\s]/g, '')) * 100);
  const pad2 = (n) => String(n).padStart(2, '0');

  // ---------- RSC ----------

  // Rows are "<id>:<json>\n"; text rows are "<id>:T<hexlen>,<raw>" with no
  // newline after the payload. The length counts UTF-8 bytes, so parse bytes.
  function parseRsc(text) {
    const bytes = new TextEncoder().encode(text);
    const dec = new TextDecoder();
    const str = (a, b) => dec.decode(bytes.subarray(a, b));
    const indexOf = (byte, from) => { for (let k = from; k < bytes.length; k++) if (bytes[k] === byte) return k; return -1; };
    const COLON = 58, COMMA = 44, NL = 10, T = 84;
    const rows = {};
    let i = 0;
    while (i < bytes.length) {
      const colon = indexOf(COLON, i);
      if (colon < 0) break;
      const id = str(i, colon).trim();
      if (bytes[colon + 1] === T && /^T[0-9a-f]+,/.test(str(colon + 1, colon + 12))) {
        const comma = indexOf(COMMA, colon);
        const len = parseInt(str(colon + 2, comma), 16);
        rows[id] = str(comma + 1, comma + 1 + len);
        i = comma + 1 + len;
        continue;
      }
      const nl = indexOf(NL, colon);
      const end = nl < 0 ? bytes.length : nl;
      const raw = str(colon + 1, end);
      try { rows[id] = JSON.parse(raw); } catch (e) { rows[id] = raw; }
      i = end + 1;
    }
    return rows;
  }

  // The action's result (row 1), with "$<id>" references resolved.
  function rscResult(text) {
    const rows = parseRsc(text);
    const resolve = (v, depth) => {
      if (typeof v === 'string') {
        if (v === '$undefined') return undefined;
        if (v.startsWith('$$')) return v.slice(1);
        const m = v.match(/^\$@?([0-9a-f]+)$/);
        if (m && m[1] in rows && depth < 8) return resolve(rows[m[1]], depth + 1);
        return v;
      }
      if (Array.isArray(v)) return v.map(x => resolve(x, depth + 1));
      if (v && typeof v === 'object') {
        const o = {};
        for (const [k, x] of Object.entries(v)) o[k] = resolve(x, depth + 1);
        return o;
      }
      return v;
    };
    return resolve('1' in rows ? rows['1'] : (rows['0'] && rows['0'].a), 0);
  }

  // ---------- CSV ----------

  // Records of fields; newlines inside quotes stay in the field. Blank
  // records are dropped.
  function splitCsv(text) {
    const records = [];
    let rec = [], cur = '', q = false;
    const endRecord = () => {
      rec.push(cur); cur = '';
      if (rec.some(f => f.trim() !== '')) records.push(rec);
      rec = [];
    };
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { rec.push(cur); cur = ''; }
      else if (ch === '\n') endRecord();
      else if (ch !== '\r') cur += ch;
    }
    endRecord();
    return records;
  }

  // NetBank CSV (newest first) → rows oldest first.
  function parseCsv(csvText) {
    const records = splitCsv(String(csvText));
    if (!records.length) return [];
    const header = records[0].map(s => s.trim());
    if (header.join('|') !== CSV_HEADER.join('|')) {
      throw new Error('CommBank: unexpected CSV header (NetBank changed its export format)');
    }
    const rows = [];
    for (const [d, description, amount, balance] of records.slice(1)) {
      const m = String(d).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      if (!m) throw new Error('CommBank: unexpected date in CSV export');
      const amountCents = toCents(amount);
      if (!Number.isFinite(amountCents)) throw new Error('CommBank: unexpected amount in CSV export (NetBank changed its export format)');
      rows.push({
        date: `${m[3]}-${m[2]}-${m[1]}`,
        description: (description || '').replace(/\s*\r?\n\s*/g, ' ').trim(),
        amountCents,
        balanceCents: balance === '' || balance === undefined ? null : toCents(balance),
      });
    }
    return rows.reverse();
  }

  // ---------- Statement PDF cells ----------

  const DATE_RE = /^(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b\s*/;
  const AMOUNT_RE = /^\$?[\d,]+\.\d{2}$/;
  const BALANCE_RE = /^\$?([\d,]+\.\d{2})\s*(CR|DR)?$/;
  // Left-margin print-control text ("0123.45678.9.1 ZZ… V01.02.03", "*#*"),
  // which pdf.js sometimes merges into the row's first cell.
  const MARGIN_X = 50;
  const stripMargin = (t) => t.replace(/^.*?V\d{2}\.\d{2}\.\d{2}/, '').replace(/^\*#\*/, '').trim();

  // Year for "DD Mon" so the date falls inside the statement period, or
  // else lies closest to it.
  function dateInPeriod(day, mon, startDate, endDate) {
    const y0 = +startDate.slice(0, 4), y1 = +endDate.slice(0, 4);
    const ms = (ymd) => Date.parse(ymd + 'T00:00:00Z');
    const dist = (iso) => (iso < startDate ? ms(startDate) - ms(iso) : iso > endDate ? ms(iso) - ms(endDate) : 0);
    let best = null;
    for (let y = y0 - 1; y <= y1 + 1; y++) {
      const iso = `${y}-${pad2(MON[mon])}-${pad2(day)}`;
      if (best === null || dist(iso) < dist(best)) best = iso;
    }
    return best;
  }

  // "$1,234.56 CR" / "$1,234.56" + "CR" / "Nil" → cents (DR negative)
  function parseBalance(texts) {
    const t = texts.join(' ').trim();
    if (/^Nil$/i.test(t)) return 0;
    const m = t.match(BALANCE_RE);
    return m ? toCents(m[1]) * (m[2] === 'DR' ? -1 : 1) : null;
  }

  // cellLines: background parse-pdf layout 'cells' ({page, y, cells:[{x,end,text}]}).
  // Columns come from each page's header line; amounts are right-aligned, so a
  // debit ends under "Debit" and a credit under "Credit". A row in progress
  // carries over a page break; lines between the break and the next page's
  // header (page numbers, account details) are skipped.
  function parseStatementCells(cellLines, period) {
    const out = { opening: null, closing: null, rows: [], errors: [], warnings: [] };
    let cols = null;
    let cur = null;       // row being collected
    let prev = null;      // running balance (cents)
    for (const ln of cellLines || []) {
      if (cols && ln.page !== cols.page) cols.waiting = true;
      const find = (t) => ln.cells.find(c => c.text === t);
      const debitH = find('Debit'), creditH = find('Credit'), transH = find('Transaction'), balH = find('Balance');
      if (debitH && creditH && transH && balH) {
        cols = {
          dateMaxX: transH.x,
          amountMinX: debitH.x - 40,
          split: (debitH.end + creditH.end) / 2,
          balanceMinX: (creditH.end + balH.x) / 2,
          page: ln.page,
        };
        continue;
      }
      if (!cols || cols.waiting) continue;

      const cells = ln.cells
        .map(c => (c.x < MARGIN_X ? { ...c, text: stripMargin(c.text) } : c))
        .filter(c => c.text);
      const first = cells[0];
      const dm = first && first.x < cols.dateMaxX ? first.text.match(DATE_RE) : null;
      if (dm) cur = { date: dateInPeriod(+dm[1], dm[2], period.startDate, period.endDate), desc: [] };
      if (!cur) continue;

      const balTexts = [];
      let amount = null;
      for (const [k, c] of cells.entries()) {
        const t = k === 0 && dm ? c.text.replace(DATE_RE, '') : c.text;
        if (!t) continue;
        if (c.x >= cols.balanceMinX) { balTexts.push(t); continue; }
        if (c.x >= cols.amountMinX) {
          if (AMOUNT_RE.test(t)) amount = toCents(t) * (c.end <= cols.split ? -1 : 1);
          continue; // lone "$" / "(" fillers in the empty column
        }
        cur.desc.push(t);
      }
      const balance = balTexts.length ? parseBalance(balTexts) : null;
      if (balance === null && amount === null) continue; // description line

      const desc = cur.desc.join(' ').replace(/\s+/g, ' ').trim();
      if (/OPENING BALANCE/i.test(desc)) {
        out.opening = balance; prev = balance; cur = null; continue;
      }
      if (/CLOSING BALANCE/i.test(desc)) {
        out.closing = balance; break;
      }
      let amt = amount, bal = balance;
      if (amt === null) {
        if (prev === null) { out.errors.push(`${cur.date}: row without an amount`); cur = null; continue; }
        amt = bal - prev;
        out.warnings.push(`${cur.date}: amount taken from the balance change`);
      }
      if (bal === null) bal = prev === null ? null : prev + amt;
      if (prev !== null && bal !== null && prev + amt !== bal) {
        out.errors.push(`${cur.date}: balance does not follow from the previous row`);
      }
      out.rows.push({ date: cur.date, description: desc, amountCents: amt, balanceCents: bal });
      prev = bal;
      cur = null;
    }
    if (!cols) out.errors.push('no transaction table found');
    else if (out.opening === null) out.errors.push('no opening balance found');
    if (cols && out.closing === null) out.errors.push('no closing balance found (statement cut short?)');
    if (out.closing !== null && prev !== null && out.closing !== prev) {
      out.errors.push('closing balance does not match the last row');
    }
    return out;
  }

  // ---------- Client ----------

  const SESSION_ERROR = 'CommBank: not logged in or session expired. Reload NetBank, log in, then try again.';
  const STATEMENTS_PATH = '/banking/accounts/statements';
  const ACTIONS = ['downloadTransactionReport', 'downloadStatementPDFBase64'];
  const MAX_CSV_WINDOWS = 6;
  const NETWORK_ERROR = 'CommBank: NetBank request failed (network error or the session ended). Reload NetBank, log in, then try again.';
  const isFatal = (e) => e && (e.message === SESSION_ERROR || e.message === NETWORK_ERROR || /NetBank changed/.test(e.message));
  // A request that doesn't complete at all (redirect to the logon host,
  // network down) affects every account: stop the export.
  async function request(path, options) {
    try { return await BE.pageFetch(path, options); } catch (e) { throw new Error(NETWORK_ERROR); }
  }
  const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  // Earliest start NetBank accepts for an export ending on `to` (5 calendar years).
  const fiveYearsBefore = (to) => {
    const d = new Date(to + 'T00:00:00Z');
    return new Date(Date.UTC(d.getUTCFullYear() - 5, d.getUTCMonth(), d.getUTCDate() + 1)).toISOString().slice(0, 10);
  };
  const looksLikeHtml = (text) => /^\s*</.test(text);

  // Every object in parsed RSC rows (React trees, props, plain data).
  function walk(value, fn, depth = 0) {
    if (depth > 60 || value === null || typeof value !== 'object') return;
    if (!Array.isArray(value)) fn(value);
    for (const v of Array.isArray(value) ? value : Object.values(value)) walk(v, fn, depth + 1);
  }
  const collectObjects = (rows, pred) => {
    const out = [];
    for (const r of Object.values(rows)) walk(r, (o) => { if (pred(o)) out.push(o); });
    return out;
  };

  function parsePdfCells(base64Data) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ action: 'parse-pdf', base64Data, layout: 'cells' }, (resp) => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else if (resp && resp.error) reject(new Error(resp.error));
        else if (resp && resp.cells) resolve(resp.cells);
        else reject(new Error('no cell layout from the PDF parser'));
      });
    });
  }

  BE.registerBank('commbank', {
    name: 'CommBank',

    getHint() {
      return 'CommBank publishes CSV history from June 2021 and statements from July 2019; anything older becomes one labelled adjustment row.';
    },

    detectCurrentAccount() {
      return null;
    },

    parseRsc,
    rscResult,
    parseCsv,
    parseStatementCells,

    async getText(path, headers) {
      const resp = await request(path, { method: 'GET', credentials: 'include', headers: headers || {} });
      if (resp.status === 401 || resp.status === 403) throw new Error(SESSION_ERROR);
      const text = await resp.text();
      if (!resp.ok) throw new Error(`CommBank ${path.split('?')[0]} failed (HTTP ${resp.status})`);
      return text;
    },

    // RSC payload of a page (header RSC: 1). A login page comes back as HTML.
    async rscGet(path) {
      const text = await this.getText(path, { RSC: '1' });
      if (looksLikeHtml(text)) throw new Error(SESSION_ERROR);
      return parseRsc(text);
    },

    // Server-action ids change with every NetBank release: read them from the
    // statements page's JS chunks.
    async discoverActions() {
      if (this._actions) return this._actions;
      let html;
      try { html = await this.getText(STATEMENTS_PATH); } catch (e) {
        if (isFatal(e)) throw e;
        throw new Error(`CommBank: NetBank changed (statements page unavailable: ${e.message}); the extension needs updating.`);
      }
      const srcs = [...new Set([...html.matchAll(/["'](\/banking\/_next\/static\/chunks\/[^"']+\.js)["']/g)].map(m => m[1]))];
      if (!srcs.length) throw new Error(SESSION_ERROR);
      const ids = {};
      for (const src of srcs) {
        if (ACTIONS.every(n => ids[n])) break;
        const js = await this.getText(src);
        for (const m of js.matchAll(/createServerReference\)?\(\s*["']([0-9a-f]{40,})["'][^)]{0,200}?["']([A-Za-z0-9_]+)["']\s*\)/g)) {
          if (ACTIONS.includes(m[2])) ids[m[2]] = m[1];
        }
      }
      for (const n of ACTIONS) {
        if (!ids[n]) throw new Error(`CommBank: NetBank changed (server action ${n} not found); the extension needs updating.`);
      }
      this._actions = ids;
      return ids;
    },

    async action(name, args) {
      const ids = await this.discoverActions();
      const resp = await request(STATEMENTS_PATH, {
        method: 'POST',
        credentials: 'include',
        headers: { 'next-action': ids[name], 'Accept': 'text/x-component', 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify([args]),
      });
      if (resp.status === 401 || resp.status === 403) throw new Error(SESSION_ERROR);
      const text = await resp.text();
      if (/Invalid Server Action/i.test(text)) {
        this._actions = null;
        throw new Error(`CommBank: NetBank changed (server action ${name} rejected); the extension needs updating.`);
      }
      if (looksLikeHtml(text)) throw new Error(SESSION_ERROR);
      if (!resp.ok) throw new Error(`CommBank ${name} failed (HTTP ${resp.status})`);
      const result = rscResult(text);
      if (!result || typeof result !== 'object') throw new Error(`CommBank ${name}: unexpected response`);
      return result;
    },

    async fetchAccounts(log) {
      log('Fetching CommBank accounts...');
      const rows = await this.rscGet('/banking');
      const seen = new Set();
      return collectObjects(rows, o => typeof o.id === 'string' && 'accountName' in o && 'numberHash' in o)
        .filter(a => !a.isClosed && !seen.has(a.id) && seen.add(a.id))
        .map(a => {
          const bal = Array.isArray(a.balances) && a.balances[0];
          return {
            id: a.id,
            exportKey: a.id,
            type: a.productName || '',
            name: `${a.accountName || a.productName || 'Account'} …${String(a.number || '').replace(/\D/g, '').slice(-4)}`,
            currency: (bal && bal.currency) || 'AUD',
            balance: bal && typeof bal.amount === 'number' ? bal.amount : null,
          };
        });
    },

    // CSV export in ≤ 5-year windows, newest first, until the range start or
    // an empty window. Rows oldest first.
    async fetchCsvRows(acct, range, log, setProgress) {
      let to = (range && range.to) || BE.localToday();
      let rows = [], partial = false;
      for (let w = 0; w < MAX_CSV_WINDOWS; w++) {
        const earliest = fiveYearsBefore(to);
        const from = range && range.from && range.from > earliest ? range.from : earliest;
        setProgress(`CommBank: ${acct.name} (${from.slice(0, 4)}–${to.slice(0, 4)})`);
        const res = await this.action('downloadTransactionReport', { arrangementId: acct.id, fromDate: from, toDate: to, fileFormat: 'CSV' });
        if (!res.success || !res.data || typeof res.data.content !== 'string') {
          if (w === 0) throw new Error(`export failed: ${res.error || 'no data'}`);
          log(`CommBank: ${acct.name}: export ${from}…${to} failed (${res.error || 'no data'}); older history skipped`);
          partial = true;
          break;
        }
        const chunk = parseCsv(atob(res.data.content));
        rows = chunk.concat(rows);
        if (range && range.from && from <= range.from) break;
        if (!chunk.length) break;
        to = addDays(from, -1);
      }
      return { rows, partial };
    },

    // Statement rows dated before `beforeDate` (and from `from`), oldest first.
    async fetchStatementRows(acct, from, beforeDate, log, setProgress) {
      const lastDay = addDays(beforeDate, -1);
      const base = `${STATEMENTS_PATH}?accountId=${encodeURIComponent(acct.id)}`;
      // A statement is listed under the financial year it ends in, so the one
      // covering lastDay can sit in the following year.
      const years = collectObjects(await this.rscGet(base), o => typeof o.label === 'string' && o.value && o.value.dateFrom && o.value.dateTo)
        .filter(fy => fy.value.dateFrom <= addDays(lastDay, 366) && (!from || fy.value.dateTo >= from));
      const byId = {};
      for (const fy of [...new Map(years.map(y => [y.label, y])).values()]) {
        const rows = await this.rscGet(`${base}&financialYear=${encodeURIComponent(fy.label)}`);
        for (const s of collectObjects(rows, o => typeof o.id === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.date || '') && /^\d{4}-\d{2}-\d{2}$/.test(o.startDate || ''))) {
          if (s.startDate <= lastDay && (!from || s.date >= from)) byId[s.id] = s;
        }
      }
      const list = Object.values(byId).sort((a, b) => a.startDate.localeCompare(b.startDate));
      // seamBalance: balance at the end of beforeDate-1, from the statements
      let rows = [], failed = false, prevClosing = null, seamBalance = null;
      for (const [i, s] of list.entries()) {
        setProgress(`CommBank: ${acct.name} statement ${i + 1}/${list.length}`);
        let parsed;
        try {
          const res = await this.action('downloadStatementPDFBase64', { accountId: acct.id, statement: { id: s.id, date: s.date } });
          if (!res.success || !res.data || typeof res.data.content !== 'string') throw new Error(res.error || 'no data');
          parsed = parseStatementCells(await parsePdfCells(res.data.content), { startDate: s.startDate, endDate: s.date });
        } catch (e) {
          if (isFatal(e)) throw e;
          log(`CommBank: ${acct.name}: statement ending ${s.date} skipped (${e.message})`);
          failed = true; prevClosing = null;
          continue;
        }
        if (parsed.errors.length) {
          log(`CommBank: ${acct.name}: statement ending ${s.date}: ${parsed.errors.length} row(s) failed the balance check`);
          failed = true;
        }
        if (parsed.warnings.length) {
          log(`CommBank: ${acct.name}: statement ending ${s.date}: ${parsed.warnings.length} warning(s) (row amount taken from the balance change)`);
        }
        if (prevClosing !== null && parsed.opening !== null && parsed.opening !== prevClosing) {
          log(`CommBank: ${acct.name}: statement ending ${s.date} doesn't open at the previous closing balance`);
          failed = true;
        }
        prevClosing = parsed.closing;
        const before = parsed.rows.filter(r => r.date < beforeDate);
        seamBalance = before.length ? before[before.length - 1].balanceCents : parsed.opening;
        rows = rows.concat(before.filter(r => !from || r.date >= from));
      }
      log(`CommBank: ${acct.name}: ${rows.length} rows from ${list.length} statement(s) before ${beforeDate}`);
      return { rows, failed, listed: list.length, seamBalance };
    },

    toRecords(acct, rows) {
      const seen = {};
      return rows.map(r => {
        let id = `cba_${acct.id.slice(0, 8)}_${r.date.replace(/-/g, '')}_${r.amountCents}_${r.balanceCents === null ? 'x' : r.balanceCents}`;
        seen[id] = (seen[id] || 0) + 1;
        if (seen[id] > 1) id += `_${seen[id]}`;
        return BE.makeRecord({
          canonical_id: id,
          date: BE.normalizeDate(r.date),
          account_id: acct.id,
          activity_type: r.amountCents < 0 ? 'DEBIT' : 'CREDIT',
          amount: BE.formatAmount(r.amountCents / 100),
          currency: acct.currency || 'AUD',
          status: 'posted',
          description: r.description,
          source: 'commbank',
        });
      });
    },

    async fetchAccountRecords(acct, range, log, setProgress) {
      const csv = await this.fetchCsvRows(acct, range, log, setProgress);
      let partial = csv.partial;
      let rows = csv.rows;
      const csvOldest = rows.length ? rows[0].date : null;
      const beforeDate = csvOldest || addDays((range && range.to) || BE.localToday(), 1);
      // Statements fill whatever the CSV doesn't cover: everything before its
      // oldest row, when the range starts earlier (or is unbounded).
      const from = range && range.from;
      if (!csv.partial && (!from || !csvOldest || from < csvOldest)) {
        const st = await this.fetchStatementRows(acct, from, beforeDate, log, setProgress);
        if (st.failed) partial = true;
        if (!st.listed && !from) {
          log(`CommBank: ${acct.name}: no statements listed before ${beforeDate}`);
          partial = true;
        }
        // seam: the statements must end at the balance the first CSV row starts from
        const first = rows[0];
        if (st.seamBalance !== null && first && first.balanceCents !== null && st.seamBalance !== first.balanceCents - first.amountCents) {
          log(`CommBank: ${acct.name}: statements don't join the CSV history on ${first.date}`);
          partial = true;
        }
        rows = st.rows.concat(rows);
      }
      log(`CommBank: ${rows.length} transactions for ${acct.name}`);
      // balance before the oldest row: what the adjustment row should equal
      const o = rows[0];
      const openingCents = o && o.balanceCents !== null ? o.balanceCents - o.amountCents : null;
      return { records: this.toRecords(acct, rows), partial, openingCents };
    },

    async fetchTransactions(accounts, log, setProgress, ranges) {
      this._actions = null;
      let all = [];
      const status = {};
      for (const acct of accounts) {
        const range = BE.rangeFor(ranges, acct.id);
        let records, r;
        try {
          r = await this.fetchAccountRecords(acct, range, log, setProgress);
          records = BE.filterRange(r.records, { [acct.id]: range });
          status[acct.id] = r.partial ? 'partial' : 'complete';
        } catch (e) {
          if (isFatal(e)) throw e;
          log(`CommBank: skipped ${acct.name}: ${e.message}`);
          status[acct.id] = 'failed';
          continue;
        }

        if (!BE.isFullRange(range)) {
          log(`CommBank: ${acct.name}: balance check skipped (partial export)`);
        } else if (typeof acct.balance !== 'number') {
          log(`CommBank: ${acct.name}: balance check skipped (NetBank returned no balance)`);
        } else {
          const sum = records.reduce((t, r) => t + Math.round(parseFloat(r.amount) * 100), 0);
          const diff = Math.round(acct.balance * 100) - sum;
          // The only legitimate difference is the balance before the oldest
          // published row; anything else means rows are missing in between.
          if (r.openingCents !== null && diff !== r.openingCents) {
            log(`CommBank: ${acct.name}: transactions don't add up to the balance; some history is missing`);
            status[acct.id] = 'partial';
          }
          if (diff === 0) {
            log(`CommBank: ${acct.name} reconciles with its balance`);
          } else {
            const oldest = records.map(r => r.date).filter(Boolean).sort()[0] || BE.normalizeDate(BE.localToday());
            records.push(BE.makeRecord({
              canonical_id: `cba_balance_adjustment_${acct.id}`,
              date: oldest,
              account_id: acct.id,
              activity_type: 'BALANCE_ADJUSTMENT',
              amount: BE.formatAmount(diff / 100),
              currency: acct.currency || 'AUD',
              status: 'posted',
              description: 'Opening balance before the earliest statement CommBank publishes online',
              source: 'reconciliation',
            }));
            log(`CommBank: ${acct.name}: adjustment ${diff > 0 ? '+' : ''}${(diff / 100).toFixed(2)} for history CommBank doesn't publish online`);
          }
        }
        all = all.concat(records);
      }
      all.sort((a, b) => b.date.localeCompare(a.date));
      return { records: all, status };
    },
  });
})();
