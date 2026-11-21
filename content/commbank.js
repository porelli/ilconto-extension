// Content script — CommBank NetBank (Australia) client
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
  // newline after the payload. Lengths count bytes; the payloads we read
  // (base64) are ASCII, so bytes == chars.
  function parseRsc(text) {
    const rows = {};
    let i = 0;
    while (i < text.length) {
      const colon = text.indexOf(':', i);
      if (colon < 0) break;
      const id = text.slice(i, colon).trim();
      if (text[colon + 1] === 'T' && /^T[0-9a-f]+,/.test(text.slice(colon + 1, colon + 12))) {
        const comma = text.indexOf(',', colon);
        const len = parseInt(text.slice(colon + 2, comma), 16);
        rows[id] = text.slice(comma + 1, comma + 1 + len);
        i = comma + 1 + len;
        continue;
      }
      const nl = text.indexOf('\n', colon);
      const end = nl < 0 ? text.length : nl;
      const raw = text.slice(colon + 1, end);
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

  function splitCsvLine(line) {
    const out = [];
    let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  }

  // NetBank CSV (newest first) → rows oldest first.
  function parseCsv(csvText) {
    const lines = String(csvText).split(/\r?\n/).filter(l => l.trim() !== '');
    if (!lines.length) return [];
    const header = splitCsvLine(lines[0]).map(s => s.trim());
    if (header.join('|') !== CSV_HEADER.join('|')) {
      throw new Error('CommBank: unexpected CSV header (NetBank changed its export format)');
    }
    const rows = [];
    for (const l of lines.slice(1)) {
      const [d, description, amount, balance] = splitCsvLine(l);
      const m = String(d).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      if (!m) throw new Error('CommBank: unexpected date in CSV export');
      rows.push({
        date: `${m[3]}-${m[2]}-${m[1]}`,
        description: (description || '').trim(),
        amountCents: toCents(amount),
        balanceCents: balance === '' || balance === undefined ? null : toCents(balance),
      });
    }
    return rows.reverse();
  }

  // ---------- Statement PDF cells ----------

  const DATE_RE = /^(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b\s*/;
  const MONEY_RE = /^[\d,]+\.\d{2}$/;
  const BAL_RE = /^\$([\d,]+\.\d{2}) (CR|DR)$/;

  // Year for "DD Mon" so the date falls inside the statement period.
  function dateInPeriod(day, mon, startDate, endDate) {
    const years = [...new Set([+startDate.slice(0, 4), +endDate.slice(0, 4)])];
    let best = null;
    for (const y of years) {
      const iso = `${y}-${pad2(MON[mon])}-${pad2(day)}`;
      if (iso >= startDate && iso <= endDate) return iso;
      best = iso;
    }
    return best;
  }

  // cellLines: background parse-pdf layout 'cells' ({page, y, cells:[{x,end,text}]}).
  function parseStatementCells(cellLines, period) {
    const out = { opening: null, closing: null, rows: [], errors: [] };
    let cols = null;      // column bounds from the page's header line
    let cur = null;       // row being collected
    let prev = null;      // running balance (cents)
    for (const ln of cellLines || []) {
      const texts = ln.cells.map(c => c.text);
      const debitH = ln.cells.find(c => c.text === 'Debit');
      const creditH = ln.cells.find(c => c.text === 'Credit');
      const transH = ln.cells.find(c => c.text === 'Transaction');
      if (debitH && creditH && transH && texts.includes('Balance')) {
        // Amounts are right-aligned: a debit ends under "Debit", a credit under "Credit".
        cols = { dateMaxX: transH.x, amountMinX: debitH.x - 40, split: (debitH.end + creditH.end) / 2 };
        cur = null;
        continue;
      }
      if (!cols) continue;
      const first = ln.cells[0];
      const dm = first && first.x < cols.dateMaxX ? first.text.match(DATE_RE) : null;
      if (dm) cur = { date: dateInPeriod(+dm[1], dm[2], period.startDate, period.endDate), desc: [] };
      if (!cur) continue;

      let balance = null, amount = null;
      for (const [k, c] of ln.cells.entries()) {
        let t = c.text;
        if (k === 0 && dm) t = t.replace(DATE_RE, '');
        const bm = t.match(BAL_RE);
        if (bm) { balance = toCents(bm[1]) * (bm[2] === 'DR' ? -1 : 1); continue; }
        if (MONEY_RE.test(t) && c.x >= cols.amountMinX) {
          amount = toCents(t) * (c.end <= cols.split ? -1 : 1);
          continue;
        }
        if (t === '$') continue;
        if (t) cur.desc.push(t);
      }
      if (balance === null && amount === null) continue; // description line

      const desc = cur.desc.join(' ').replace(/\s+/g, ' ').trim();
      if (/OPENING BALANCE/i.test(desc)) {
        out.opening = balance; prev = balance; cur = null; continue;
      }
      if (/CLOSING BALANCE/i.test(desc)) {
        out.closing = balance; break;
      }
      if (amount === null) {
        if (prev === null) { out.errors.push(`${cur.date}: row without an amount`); cur = null; continue; }
        amount = balance - prev;
      }
      if (balance === null) balance = prev === null ? null : prev + amount;
      if (prev !== null && balance !== null && prev + amount !== balance) {
        out.errors.push(`${cur.date}: balance does not follow from the previous row`);
      }
      out.rows.push({ date: cur.date, description: desc, amountCents: amount, balanceCents: balance });
      prev = balance;
      cur = null;
    }
    if (out.closing !== null && prev !== null && out.closing !== prev) {
      out.errors.push('closing balance does not match the last row');
    }
    return out;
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
  });
})();
