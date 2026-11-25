// Il Conto extension: what an adapter's run gives, as files and as Il
// Conto's import API takes it (ADR-1005).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Pure functions over a run's report (runner/runs.js), shared by "Save files"
// and "Export to Il Conto":
// - the files Il Conto's import page reads: the bank CSV (transactions), the
//   investment CSV (a broker's activity, ADR-0857), the grants CSV (RSU
//   tranches), an `ilconto.receipts` file (receipts), and the statements and
//   other files the adapter downloaded, as they are;
// - the import API's bodies: review batches of one source each (records and
//   balances, with the adapter's provenance, ADR-0991), the grants import,
//   and `ilconto.receipts` files under the API's size limit.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoFormats = api;
})(globalThis, () => {
  'use strict';

  /** The bank CSV's columns: Il Conto's extension CSV (importers' fixture `ilconto-extension.csv`). */
  const BANK_COLUMNS = [
    'canonical_id', 'date', 'account_id', 'activity_type', 'sub_type', 'amount', 'currency', 'status',
    'description', 'e_transfer_name', 'institution_name', 'source', 'registered_type',
  ];
  /** The investment CSV's columns (ADR-0857), as content/common.js writes them. */
  const INVESTMENT_COLUMNS = [
    'canonical_id', 'date', 'account_id', 'institution_name', 'registered_type', 'activity_type',
    'security_name', 'symbol', 'isin', 'quantity', 'price', 'amount', 'fee', 'withholding', 'balance',
    'currency', 'memo', 'tranche_id',
  ];
  /** The grants CSV's columns (Il Conto's docs/imports/grants-csv.md). */
  const GRANT_COLUMNS = [
    'grant_id', 'tranche_id', 'account_id', 'institution_name', 'plan_type', 'grant_date', 'security_name',
    'symbol', 'isin', 'vest_date', 'units', 'status', 'vested_units', 'strike', 'currency', 'grant_fmv', 'memo',
  ];

  /** The import API's limits (Il Conto's review batches, grants import, receipts import). */
  const LIMITS = { records: 20_000, balances: 1_000, grants: 5_000, receiptsBytes: 30 * 1024 * 1024 };

  /** The longest import source Il Conto takes (its import API's MAX_SOURCE). */
  const MAX_SOURCE = 50;

  /**
   * The import source of every row and balance of adapter `id`'s runs, as
   * Il Conto's own runners name it (`ilconto_plugins::source::run_source`):
   * `plugin_<id with dots as underscores>`, or `plugin_` and the first 32
   * hex digits of the id's SHA-256 (`sha256`, hex) when that would pass 50
   * characters. So rows read here and in Il Conto's browsers are one
   * source's, and Il Conto finds those it already has.
   */
  function runSource(id, sha256) {
    const readable = `plugin_${id.replaceAll('.', '_')}`;
    return readable.length <= MAX_SOURCE ? readable : `plugin_${sha256.slice(0, 32)}`;
  }

  /** `items` with their `source` set to `source`. */
  const sourced = (items, source) => items.map((item) => ({ ...item, source }));

  /** One CSV field: quoted when it holds a comma, a quote or a line break. */
  function field(value) {
    const s = value === null || value === undefined ? '' : String(value);
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  }

  const csv = (columns, rows) => [columns.join(','), ...rows.map((row) => columns.map((c) => field(row[c])).join(','))].join('\n');

  /** Transactions as the bank CSV. */
  const bankCsv = (records) => csv(BANK_COLUMNS, records);

  /** A broker's activity (records with `investment`) as the investment CSV. */
  function investmentCsv(records) {
    return csv(INVESTMENT_COLUMNS, records.map((r) => {
      const line = r.investment;
      const security = line.security || {};
      return {
        ...r,
        activity_type: line.kind,
        security_name: security.name,
        symbol: security.symbol,
        isin: security.isin,
        quantity: line.quantity,
        price: line.price,
        fee: line.fee,
        withholding: line.withholding,
        memo: r.description,
        // A vest's tranche (ADR-0983), the file's last column.
        tranche_id: line.tranche,
      };
    }));
  }

  /** Grant tranches as the grants CSV. */
  const grantsCsv = (rows) => csv(GRANT_COLUMNS, rows);

  /** Receipts as one `ilconto.receipts` file, oldest first. */
  function receiptsFile(receipts, source, exportedAt) {
    const sorted = [...receipts].sort((a, b) => `${a.date}${a.time || ''}`.localeCompare(`${b.date}${b.time || ''}`) || String(a.id).localeCompare(String(b.id)));
    return JSON.stringify({ format: 'ilconto.receipts', version: 1, source, exported_at: exportedAt, receipts: sorted }, null, 1);
  }

  /** The store's domain a receipts file names: its first institution's. */
  const receiptSource = (manifest) => manifest.institutions[0].domain.toLowerCase();

  /** A file name's stem for an adapter's run on `date` (YYYY-MM-DD). */
  const stem = (manifest, date) => `${manifest.id.replaceAll('.', '-')}-${date}`;

  /** A downloaded file's name, kept to letters, digits, dots, hyphens and underscores. */
  const safeName = (name) => String(name).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '_') || 'file';

  /**
   * The files "Save files" writes for a run's `report` of `manifest`, at
   * `exportedAt` (ISO), its rows under the import `source` (runSource):
   * each `{name, type, text}` or `{name, type, base64}`.
   */
  function files(report, manifest, exportedAt, source) {
    const out = [];
    const base = stem(manifest, exportedAt.slice(0, 10));
    const { transactions = [], investments = [], grants = [], receipts = [] } = report.outputs || {};
    if (transactions.length > 0) out.push({ name: `${base}-transactions.csv`, type: 'text/csv', text: bankCsv(sourced(transactions, source)) });
    if (investments.length > 0) out.push({ name: `${base}-investments.csv`, type: 'text/csv', text: investmentCsv(sourced(investments, source)) });
    if (grants.length > 0) out.push({ name: `${base}-grants.csv`, type: 'text/csv', text: grantsCsv(grants) });
    if (receipts.length > 0) out.push({ name: `${base}-receipts.json`, type: 'application/json', text: receiptsFile(receipts, receiptSource(manifest), exportedAt) });
    for (const file of report.files || []) out.push({ name: `${base}-${safeName(file.name)}`, type: file.media_type, base64: file.bytes });
    return out;
  }

  /** `items` in chunks of at most `size`. */
  function chunks(items, size) {
    const out = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
  }

  /**
   * The review batches for a run's records and balances, all under the
   * import `source` (runSource: the import API takes one per batch), within
   * its limits, each with `provenance`.
   */
  function reviewBatches(report, provenance, source) {
    const { transactions = [], investments = [], balances = [] } = report.outputs || {};
    const r = chunks(sourced([...transactions, ...investments], source), LIMITS.records);
    const b = chunks(sourced(balances, source), LIMITS.balances);
    const out = [];
    for (let i = 0; i < Math.max(r.length, b.length); i += 1) out.push({ records: r[i] || [], balances: b[i] || [], provenance });
    return out;
  }

  /**
   * `ilconto.receipts` files for a run's receipts, each under the import
   * API's size limit (a receipt alone over it is sent alone, and refused).
   */
  function receiptFiles(receipts, source, exportedAt) {
    const out = [];
    let current = [];
    let bytes = 0;
    for (const receipt of receipts) {
      const size = new TextEncoder().encode(JSON.stringify(receipt)).length + 2;
      if (current.length > 0 && bytes + size > LIMITS.receiptsBytes) {
        out.push(receiptsFile(current, source, exportedAt));
        current = [];
        bytes = 0;
      }
      current.push(receipt);
      bytes += size;
    }
    if (current.length > 0) out.push(receiptsFile(current, source, exportedAt));
    return out;
  }

  /**
   * Il Conto's review state for a run's adapter (ADR-0991): bundled ones are
   * the release's, reviewed; a recipe is unreviewed, whatever its entry says
   * (an entry is the extension's own data, kept as a message gave it: only a
   * signed catalogue may say it was reviewed, which X-6 looks up when it
   * sends); a local adapter is local.
   */
  function review(kind) {
    if (kind === 'bundled') return 'reviewed';
    if (kind === 'recipe') return 'unreviewed';
    return 'local';
  }

  return { MAX_SOURCE, runSource, sourced, BANK_COLUMNS, INVESTMENT_COLUMNS, GRANT_COLUMNS, LIMITS, field, bankCsv, investmentCsv, grantsCsv, receiptsFile, receiptSource, stem, safeName, files, chunks, reviewBatches, receiptFiles, review };
});
