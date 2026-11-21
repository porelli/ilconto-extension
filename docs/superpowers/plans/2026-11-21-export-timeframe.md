# Export Timeframe Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user export a chosen timeframe (Full history / Since last export / Custom), with every bank fetching only that range and the extension remembering each account's last complete export.

**Architecture:** The panel computes a per-account range and sends it in the `start` message; `common.js` passes `ranges` to each bank's `fetchTransactions`, which fetches only that range and returns `{ records, status }`. The panel stores `lastExport` dates in `chrome.storage.local` after a successful download, only for `complete` accounts. Pure timeframe logic lives in `sidepanel/timeframe.js` so it is unit-testable.

**Tech Stack:** Plain extension JavaScript (Firefox MV2 / Chrome MV3), `node --test` with `tests/helpers/load-bank.mjs` (vm sandbox, fixture `pageFetch`).

**Spec:** `docs/superpowers/specs/2026-11-21-export-timeframe-design.md`

## Global Constraints

- Range: `{ from: 'YYYY-MM-DD' | null, to: 'YYYY-MM-DD' | null }`, inclusive; `null` = unbounded; full history = `{ from: null, to: null }`.
- `ranges` is keyed by the panel's account `id`; storage is keyed by the account's `exportKey`.
- `inRange` compares `record.date.slice(0, 10)` against the bounds — never a time-zone conversion.
- "Today" = browser local date, `new Date().toLocaleDateString('en-CA')` (`BE.localToday()`).
- Overlap for "Since last export": 7 days.
- `fetchTransactions` returns `{ records, status }`, `status[accountId] ∈ 'complete' | 'partial' | 'failed'`; zero rows in range is `complete`.
- Balance checks / `BALANCE_ADJUSTMENT` rows only when `BE.isFullRange(range)`; otherwise log `"<account>: balance check skipped (partial export)"`.
- Storage keys: `lastExport:<bankId>:<exportKey>` → `{ date, at }`; `timeframe:<bankId>` → `'since' | 'full' | 'custom'`.
- `lastExport` written only after a successful CSV download, only for `complete` accounts, never moving backwards; a Custom export advances it only if its `from` ≤ stored date; Full always sets it.
- `exportKey`: default `id`; CTFS = card last 4 digits.
- Full-history behaviour of every bank must be unchanged (same rows, same reconciliation).

## Review Focus

- A sub-failure inside one account (one TD statement PDF, one BMO window, CTFS pending rows) must mark that account `partial`, never `complete` — Tasks 4–8 each include a `<bank>: sub-failure marks the account partial` test.
- Range boundaries are inclusive on both ends, by the bank's printed date — Task 1 tests `inRange includes both bounds` and `inRange ignores the time-zone offset`.
- An account never exported before picks Full history under "Since last export", and the panel says so — Task 2 test `computeRanges falls back to full history without a stored date`.
- A ranged export must not include adjustment rows even when totals differ — every module task has `<bank>: partial range skips reconciliation`.
- A download that fails must not advance any stored date — Task 3 test `lastExport is not written when the download fails`.

---

### Task 1: Shared range helpers and the port contract

**Files:** Modify `content/common.js`; Create `tests/common-range.test.mjs`.

**Interfaces:**
- Produces on `BE`: `rangeFor(ranges, accountId) → Range` (missing/undefined → full), `inRange(isoDate, range) → boolean`, `isFullRange(range) → boolean`, `localToday() → 'YYYY-MM-DD'`, `filterRange(records, rangesById) → records` (keeps a record when `inRange(record.date, rangeFor(rangesById, record._rangeKey ?? record.account_id))` — modules whose `account_id` differs from the panel id set `_rangeKey`, which `recordsToCsv` ignores since it isn't a CSV header).
- Port handler: reads `message.ranges` (default `{}`), calls `client.fetchTransactions(..., ranges)`, accepts either an array (legacy) or `{ records, status }`, and posts `{ type: 'done', records, status }` (legacy array → `status` = `{}`).
- `download-csv` message accepts optional `filenameSuffix`; filename = `${bankId}_transactions_${filenameSuffix || BE.todayStr()}.csv`.

- [ ] Step 1: Write failing tests: `inRange includes both bounds` ('2026-01-01…' and '2026-01-31…' in `{from:'2026-01-01',to:'2026-01-31'}`, '2025-12-31…' and '2026-02-01…' out); `inRange ignores the time-zone offset` ('2026-01-01T00:00:00+00:00' in `{from:'2026-01-01'}`; '2026-01-01T23:30:00-05:00' in `{to:'2026-01-01'}`); `rangeFor defaults to full`; `isFullRange` true only for both null; `port passes ranges and returns status` (register a fake bank whose `fetchTransactions` records its last argument and returns `{records:[r], status:{a:'complete'}}`; drive the port listener captured from the `chrome.runtime.onConnect` stub — extend `load-bank.mjs` to capture registered listeners); `legacy array return still works`; `download filename uses filenameSuffix`.
- [ ] Step 2: `node --test tests/` → new tests FAIL.
- [ ] Step 3: Implement in `content/common.js`; extend `tests/helpers/load-bank.mjs` to expose captured `onMessage`/`onConnect` listeners.
- [ ] Step 4: `node --test tests/ && ./scripts/build.sh` → PASS, built.
- [ ] Step 5: Commit `feat: shared export ranges and per-account status`.

### Task 2: Timeframe logic module

**Files:** Create `sidepanel/timeframe.js`; Create `tests/timeframe.test.mjs`.

**Interfaces:** `globalThis.Timeframe = {`
- `computeRanges(accounts, choice, stored, today, custom) → { [accountId]: Range }` — `choice` `'since'|'full'|'custom'`; `stored` = `{ [exportKey]: { date } }`; since: `from = stored.date − 7 days`, `to = null`; missing stored → full; custom: `{ from: custom.from || null, to: custom.to || null }` for all.
- `nextStored(accounts, choice, ranges, status, stored, today) → { [exportKey]: { date, at } }` — only `status[id] === 'complete'`; candidate date = `ranges[id].to || today`; full always sets; never earlier than existing; custom only if `ranges[id].from === null || existing === undefined || ranges[id].from <= existing.date`.
- `filenameSuffix(ranges, today) → string` — full for all → `today`; else `<earliest from or 'start'>_to_<latest to or today>`.
`}`

- [ ] Step 1: Failing tests: `computeRanges since subtracts 7 days` (stored 2026-11-21 → from 2026-11-14); `computeRanges falls back to full history without a stored date`; `computeRanges custom applies to every account`; `nextStored skips partial and failed accounts`; `nextStored never moves backwards`; `nextStored custom leaves no gap` (stored 2026-06-30, custom from 2026-08-01 → unchanged; from 2026-06-01 to 2026-09-30 → 2026-09-30); `nextStored full always sets`; `filenameSuffix` cases (`'2026-11-21'`; `'2026-11-14_to_2026-11-21'`; `'start_to_2020-06-30'`).
- [ ] Step 2: run → FAIL. Step 3: implement (plain script, no DOM). Step 4: `node --test tests/` → PASS. Step 5: commit `feat: timeframe range and last-export logic`.

### Task 3: Panel UI and storage

**Files:** Modify `sidepanel/panel.html`, `sidepanel/panel.js`; Create `tests/panel-storage.test.mjs`.

**Interfaces:**
- Consumes `Timeframe.*` (Task 2), port `done` with `status` and `download-csv` `filenameSuffix` (Task 1).
- Produces in `panel.js` (exported for tests via `globalThis.BEPanel` when `globalThis.__BE_TEST__`): `async loadStored(bankId, accounts) → stored`, `async saveStored(bankId, updates)`.
- UI per the spec sketch: radio Since/Full/Custom + From/To date inputs above the account list; each account row shows `last export <date>` or `never exported — full history`; choice persisted as `timeframe:<bankId>`; default `since` when any account has a stored date else `full`.
- Flow: Fetch Transactions computes `ranges` and sends them in `start`; on `done` keeps `status` and logs every non-complete account (`"<name>: partial — last export date not updated"`); on successful download calls `nextStored` then `saveStored`; failed download writes nothing.
- `panel.html`: load `timeframe.js` before `panel.js`.

- [ ] Step 1: Failing tests (load `sidepanel/timeframe.js` + `panel.js` in the vm with a `chrome.storage.local` stub and minimal DOM stubs, `__BE_TEST__ = true`): `loadStored reads lastExport keys by exportKey`; `saveStored writes lastExport keys`; `lastExport is not written when the download fails` (drive the download handler with a `download-csv` response `{ error }` → storage untouched).
- [ ] Step 2: run → FAIL. Step 3: implement UI + storage. Step 4: `node --test tests/ && ./scripts/build.sh` → PASS. Step 5: commit `feat(panel): timeframe selector and last-export memory`.

### Task 4: ubank honours ranges

**Files:** Modify `content/ubank.js`, `tests/ubank.test.mjs`.

**Interfaces:** `fetchTransactions(accounts, log, setProgress, ranges) → { records, status }`; `fetchAccountTransactions(account, log, setProgress, range)` uses `fromDate = range.from || HISTORY_START`, `toDate = range.to ? range.to + 1 day : tomorrowUtc()` (API end is exclusive-safe; `BE.filterRange` trims); accounts get `exportKey = id`.

- [ ] Step 1: Failing tests: `ubank: range sets fromDate and toDate`; `ubank: rows outside the range are dropped`; `ubank: partial range skips reconciliation` (balance mismatch, ranged → no adjustment, log `balance check skipped (partial export)`); `ubank: status complete / failed per account`; existing tests updated to read `.records`.
- [ ] Step 2 → FAIL; Step 3 implement; Step 4 `node --test tests/` → PASS; Step 5 commit `feat(ubank): fetch only the export range`.

### Task 5: Wealthsimple honours ranges

**Files:** Modify `content/wealthsimple.js`; Create `tests/wealthsimple.test.mjs`.

**Interfaces:** `fetchTransactions(auth, accountIds, log, setProgress, ranges) → { records, status }`. Feed `condition` gets `startDate` (`<from>T00:00:00.000Z`) when the union of ranges has a `from`; `endDate` from `to` (+1 day) else as today; records then `BE.filterRange`d per account; cashback rows filtered too; reconciliation only for full ranges; status: `failed` if the feed call throws, `partial` if a spend-transactions call failed, else `complete`.

- [ ] Step 1: Failing tests with fixture GraphQL responses (`FetchActivityFeedItems`, `SpendTransactions`, `FetchCashBalance`): `wealthsimple: range sets startDate and endDate`; `wealthsimple: rows outside the range are dropped`; `wealthsimple: partial range skips reconciliation`; `wealthsimple: sub-failure marks the account partial` (SpendTransactions error); `wealthsimple: full range unchanged` (adjustment row still added on mismatch).
- [ ] Steps 2–5 as above; commit `feat(wealthsimple): fetch only the export range`.

### Task 6: TD and TD WebBroker honour ranges

**Files:** Modify `content/td.js`, `content/td-webbroker.js`; Create `tests/td.test.mjs`.

**Interfaces:** `td.fetchTransactions(accounts, log, setProgress, ranges) → { records, status }`:
- banking windows start at `range.to || today` and stop once a window starts before `range.from` (still horizon-aware);
- card cycles stop after the first cycle whose last posted date < `range.from`;
- statements: only documents whose name-period overlaps the range, and none when `range.from` ≥ the account's oldest API row date;
- a failed statement PDF, banking window (other than horizon 400) or card cycle → `partial`; a thrown account → `failed`; reconciliation only for full ranges.
`webbroker.fetchTransactions(accounts, log, setProgress, ranges) → { records, status }` with `startDate = max(range.from, 24-month limit)`, `endDate = range.to || now`.

- [ ] Step 1: Failing tests: `td: banking windows stop at range.from`; `td: statements outside the range are not downloaded`; `td: no statements when the API covers range.from`; `td: partial range skips reconciliation`; `td: sub-failure marks the account partial` (one PDF download fails); `td: full range unchanged` (existing adjustment behaviour); `webbroker: range clamps to 24 months`.
- [ ] Steps 2–5; commit `feat(td): fetch only the export range`.

### Task 7: BMO honours ranges

**Files:** Modify `content/bmo.js`; Create `tests/bmo.test.mjs`.

**Interfaces:** `fetchTransactions(accounts, log, setProgress, ranges) → { records, status }`; 180-day windows from `range.to || today` back to `range.from` (all 8 when unbounded); statements only when `range.from` is null or earlier than the oldest API row, and only documents overlapping the range; a failed window after the first or a skipped statement → `partial`. DPoP signing is stubbed in tests (`makeDpopProof` replaced on the client).

- [ ] Step 1: Failing tests: `bmo: windows stop at range.from`; `bmo: statements skipped when the API covers range.from`; `bmo: partial range skips reconciliation` (if BMO has none, assert no adjustment rows); `bmo: sub-failure marks the account partial`; `bmo: full range unchanged`.
- [ ] Steps 2–5; commit `feat(bmo): fetch only the export range`.

### Task 8: Tangerine and CTFS honour ranges

**Files:** Modify `content/tangerine.js`, `content/ctfs.js`; Create `tests/tangerine-ctfs.test.mjs`.

**Interfaces:**
- Tangerine: `periodFrom = (range.from || '2018-01-01') + 'T00:00:00.000'`, `periodTo = (range.to || localToday) + 'T23:59:59.999'`; returns `{ records, status }`.
- CTFS: accounts get `exportKey` = card last 4; records get `_rangeKey` = the panel account id (their `account_id` is the card suffix); only billing periods overlapping the range; a failed posted/authorized/statement call → `partial`.

- [ ] Step 1: Failing tests: `tangerine: range sets periodFrom and periodTo`; `tangerine: rows outside the range are dropped`; `ctfs: only overlapping billing periods are fetched`; `ctfs: exportKey is the card last 4`; `ctfs: sub-failure marks the account partial`.
- [ ] Steps 2–5; commit `feat(tangerine,ctfs): fetch only the export range`.

### Task 9: Live verification

**Files:** none (fix in the owning task's file if a check fails).

- [ ] Step 1: `./scripts/build.sh`; reload the extension in Chrome for Testing (`/tmp/be-chrome-profile`, port 9333).
- [ ] Step 2: For each bank with a live session (at least ubank, plus any the user logs into): Full history export → totals reconcile exactly as before; then Custom range (e.g. last 30 days) → only rows in range, no adjustment rows, log says balance check skipped; then a "Since last export" fetch → ranges start 7 days before the stored date.
- [ ] Step 3: In the real side panel (user-driven): pick each timeframe, download, reopen the panel and confirm the "last export" dates shown; confirm a failed fetch doesn't move them.
