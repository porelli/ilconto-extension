# CommBank NetBank Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Export every CommBank NetBank account with full history (CSV export since 2021-06-01, statement PDFs back to July 2019, a labelled adjustment for anything older), honouring the export timeframe.

**Architecture:** New content script `content/commbank.js` registered as `commbank`. It discovers NetBank's Next.js server-action IDs at runtime, calls `downloadTransactionReport` (CSV) and `downloadStatementPDFBase64` (PDF), parses RSC responses, parses statements from background `parse-pdf` cells, and returns `{ records, status }` like the other banks.

**Tech Stack:** Plain extension JavaScript (Firefox MV2 / Chrome MV3), `node --test` with `tests/helpers/load-bank.mjs`.

**Spec:** `docs/superpowers/specs/2026-11-21-commbank-support-design.md`

## Global Constraints

- Host `netbank.web.commbank.com.au`; bank id `commbank`; record `source: 'commbank'`; currency default `AUD`.
- Action requests: `POST /banking/accounts/statements`, headers `next-action: <id>`, `Accept: text/x-component`, `Content-Type: text/plain;charset=UTF-8`, body `JSON.stringify([args])`.
- Action IDs discovered from chunks referenced by `GET /banking/accounts/statements` HTML, regex `createServerReference\)?\(\s*["']([0-9a-f]{40,})["'][^)]{0,200}?["'](<name>)["']\s*\)`.
- CSV window ≤ 5 calendar years: `from = to − 5 years + 1 day`.
- Record date: `YYYY-MM-DD` → `BE.normalizeDate` (`…T00:00:00+00:00`).
- canonical_id: `cba_<acct.id first 8>_<yyyymmdd>_<amountCents>_<balanceCents>`, repeats get `_2`, `_3`… (counted per account, in chronological order).
- Ranges / status / reconciliation rules exactly as in the export-timeframe plan (`BE.rangeFor`, `BE.filterRange`, `BE.isFullRange`; reconcile only on full range; log `"<account>: balance check skipped (partial export)"`).
- Adjustment row: `activity_type: 'BALANCE_ADJUSTMENT'`, `source: 'reconciliation'`, `canonical_id: cba_balance_adjustment_<acct.id>`, dated at the oldest row, description `Opening balance before the earliest statement CommBank publishes online`.
- Never log account numbers, BSB, PDF text, names or addresses. Fixtures are synthetic.

## Review Focus

- Session expired (login HTML or 401/403 instead of RSC) must stop the whole export with a clear message, not mark accounts failed one by one — Task 2 `commbank: session error is fatal`.
- Statement rows on or after the oldest CSV date must not duplicate CSV rows — Task 2 `commbank: statements only fill before the CSV`.
- A statement year boundary (Dec in a Dec–Jun statement) gets the right year — Task 1 `parser assigns years across the new year`.
- A wrapped description whose amounts sit on a later line still yields one row with the full description — Task 1 `parser joins wrapped descriptions`.
- A balance chain break at the CSV/statement seam marks the account partial — Task 2 `commbank: seam mismatch marks partial`.

---

### Task 1: Pure parsers (RSC, CSV, statement cells)

**Files:** Create `content/commbank.js` (parsers exposed on the client as `parseRsc`, `parseCsv`, `parseStatementCells`, plus `registerBank('commbank', …)` skeleton); Create `tests/commbank.test.mjs`.

**Interfaces (Produces):**
- `parseRsc(text) → { [rowId]: value }` — JSON rows parsed; `T<hexlen>,` rows read by length as strings; `result(text)` helper returns row `1` with `"$<id>"` string values resolved one level (used for `data.content`).
- `parseCsv(csvText) → [{ date:'YYYY-MM-DD', description, amountCents, balanceCents }]` oldest first (input is newest first); throws on an unknown header.
- `parseStatementCells(cellLines, { startDate, endDate }) → { opening: cents|null, closing: cents|null, rows:[{ date, description, amountCents, balanceCents }], errors:[string] }` — cellLines are background `layout:'cells'` lines `{page, y, cells:[{x,end,text}]}`; columns located from the header line (`Date`/`Transaction`/`Debit`/`Credit`/`Balance`) on each page; a money cell whose `end` is ≤ midpoint between Debit header end and Credit header end is a debit; lone `$` cells ignored; balance `$1,234.56 CR|DR` (DR negative); each row checked `prev + amount === balance` (mismatch pushes an error); stops at `CLOSING BALANCE`.

- [ ] Step 1: Failing tests: `parseRsc reads text rows by length` (`'0:{"a":"$@1"}\n1:{"success":true,"data":{"content":"$2"}}\n2:T5,hello'` with the T row first in the stream too — result content `'hello'`); `parseCsv converts dates and cents, oldest first`; `parseCsv rejects an unknown header`; `parser reads opening, rows and closing` (synthetic cells: header, OPENING BALANCE $100.00 CR, a debit 10.00 → $90.00 CR, a credit 5.50 → $95.50 CR, CLOSING BALANCE); `parser joins wrapped descriptions`; `parser assigns years across the new year` (period 2020-12-31..2021-06-30, rows `31 Dec` → 2020-12-31, `04 Jan` → 2021-01-04); `parser reports a balance mismatch`; `parser ignores the summary block after closing`.
- [ ] Step 2: `node --test tests/commbank.test.mjs` → FAIL (module missing).
- [ ] Step 3: Implement the parsers.
- [ ] Step 4: `node --test tests/` → PASS.
- [ ] Step 5: Commit `feat(commbank): RSC, CSV and statement parsers`.

### Task 2: Client — accounts, CSV windows, statements, reconciliation

**Files:** Modify `content/commbank.js`, `tests/commbank.test.mjs`.

**Interfaces:**
- Consumes Task 1 parsers.
- `discoverActions() → { downloadTransactionReport, downloadStatementPDFBase64 }` (cached per export); missing → throw `CommBank: NetBank changed (server action <name> not found); the extension needs updating.` (fatal).
- `action(name, args) → result row` — session error (status 401/403, redirect to a non-`/banking` URL, or an HTML body) → throw `CommBank: not logged in or session expired. Reload NetBank, log in, then try again.` (fatal).
- `fetchAccounts(log) → [{ id, exportKey:id, name:'<accountName> …<last4>', type: productName, currency, balance:number|null }]` from `GET /banking` (`RSC: 1`), skipping `isClosed`.
- `fetchCsvRows(acct, range, log) → rows` (oldest first) via 5-year windows ending `range.to || BE.localToday()`; stop when a window's start ≤ `range.from` or it returns no rows; `{success:false}` on the first window → throw (account failed); on a later window → log + partial.
- `fetchStatementRows(acct, from, beforeDate, log) → { rows, failed }` — FY list from `GET /banking/accounts/statements?accountId=…` (`RSC: 1`, objects `{"label","value":{"dateFrom","dateTo"}}`), statements per overlapping FY (`…&financialYear=<label>`, objects `{"id","date","startDate"}`), PDF via `downloadStatementPDFBase64`, cells via `chrome.runtime.sendMessage({action:'parse-pdf', base64Data, layout:'cells'})`; rows kept when `date < beforeDate`; a parse error or download failure sets `failed`.
- `fetchTransactions(accounts, log, setProgress, ranges) → { records, status }`.

- [ ] Step 1: Failing tests (fake `pageFetch` routes by URL + `next-action` header; `sendMessage` stub returns synthetic cells): `detectBank returns commbank`; `commbank: accounts from the home payload` (closed account skipped, name ends `…<last4>`, no full number in name); `commbank: csv windows step back 5 years and stop on empty`; `commbank: range limits csv windows and skips statements`; `commbank: statements only fill before the CSV`; `commbank: seam mismatch marks partial`; `commbank: full range adds labelled adjustment`; `commbank: partial range skips reconciliation`; `commbank: session error is fatal`; `commbank: missing action id is fatal`; `commbank: repeated rows get distinct ids`.
- [ ] Step 2: run → FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: `node --test tests/` → PASS.
- [ ] Step 5: Commit `feat(commbank): NetBank client with CSV export and statements`.

### Task 3: Wiring and live verification

**Files:** Modify `content/common.js` (`detectBank`: `commbank.com.au → commbank`, if not done in Task 2), `manifest.json`, `manifest-chrome.json` (host permission + content script entry like ubank: `content/common.js`, `content/commbank.js`, plus wherever ubank's host appears), `sidepanel/panel.js` (supported banks list adds `CommBank`).

- [ ] Step 1: Edit wiring; `node --test tests/ && ./scripts/build.sh` → PASS, built.
- [ ] Step 2: Reload the extension in Chrome for Testing (port 9333); with the NetBank tab, run Full history through the content-script port: each account reconciles (Personal account with one adjustment row ≈ its July 2019 opening balance; others ideally none), seam checks pass, no account `partial`.
- [ ] Step 3: Custom range (last 30 days) → only rows in range, no statements downloaded, no adjustment row.
- [ ] Step 4: Commit `feat(commbank): wire NetBank into manifests and panel`.
