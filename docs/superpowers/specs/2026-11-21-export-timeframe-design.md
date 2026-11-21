# Export timeframe and "since last export" — design

## Intent

The user loads these CSVs into IlConto to track all their accounts. Full-history exports now take minutes for TD and BMO (PDF statements) and re-send years of rows every time. They want to choose a timeframe for an export, and have the extension remember when each account was last exported so the next export can pick up from there.

IlConto deduplicates imports on `canonical_id` (and replaces a held pending row once it posts), so overlapping exports are safe: re-sent rows are reported as duplicates, not double-counted.

## Goals

- In the side panel, choose the export timeframe before fetching transactions:
  - **Full history** (today's behaviour),
  - **Since last export** — per account, from its last export date minus a 7-day overlap,
  - **Custom range** — From / To dates.
- Remember, per bank and account, the date of the last export, and show it next to each account in the list.
- Each bank module fetches **only** the requested range (approach B, chosen by the user): fewer API calls, and TD/BMO download only the statements whose period overlaps the range.
- Ranged exports are correct for the range: every transaction in it, nothing outside it.

## Non-goals

- Scheduling or automatic exports.
- Sending data to IlConto directly (the CSV workflow stays).
- Changing the CSV columns.

## Anti-goals

- A ranged export silently missing rows that a full export would contain for the same dates.
- Balance-adjustment rows in a ranged export (they only mean something over the full history), or a "last export" date that advances when nothing was downloaded.

## Approaches considered

- A. Filter rows in the panel only — simple, but no time saved (TD/BMO still download every statement).
- **B. Each bank module fetches only the range (chosen).** Fast everywhere; every module changes and needs tests.
- C. B for TD/BMO only plus a panel filter — rejected by the user in favour of B.

## Decisions

### Range model
- A range is `{ from: 'YYYY-MM-DD' | null, to: 'YYYY-MM-DD' | null }`, inclusive, dates in the user's local calendar. `null` means unbounded. Full history = `{ from: null, to: null }`.
- The panel sends **per-account** ranges in the existing `start` message: `ranges: { [accountId]: Range }` (Since-last-export gives each account its own `from`). `common.js` passes `ranges` as a new last argument to `client.fetchTransactions(...)`; modules read their account's range via a shared helper `BE.rangeFor(ranges, accountId) → Range` (missing → full).
- Shared helpers in `common.js`: `BE.inRange(isoDate, range) → boolean` and `BE.isFullRange(range) → boolean`. `inRange` compares the **calendar date as the bank wrote it** — the first 10 characters of the record's normalised date — never a time-zone conversion (converting would shift TD/BMO/CTFS date-only rows, stored as `T00:00:00+00:00`, back a day in Canada). *(my call)* "Today" for an open `to` and for the stored export date is the browser's local date (`toLocaleDateString('en-CA')`), not `BE.todayStr()` (UTC). *(my call)*
- Every module drops rows outside its account's range before returning (B: modules are responsible; there is no separate panel filter).
- When accounts in one export have different `from` dates, the filename uses the earliest. *(my call)*

### Per-module behaviour (each fetches only what the range needs)
- **Wealthsimple:** activity feed condition gets `startDate`/`endDate` from the range (it already sends `endDate`); spend-transaction cashback rows filtered to the range; reconciliation only for a full range.
- **TD banking:** 60-day windows run from `to` back to `from` (still stopping at TD's horizon). **TD card:** stop fetching cycles once a cycle ends before `from`. **TD statements:** only documents whose period (from the name) overlaps the range; skipped entirely when the API already covers `from`.
- **TD WebBroker:** request `startDate`/`endDate` clamped to the 24-month limit.
- **BMO:** 180-day windows from `to` back to `from`; statements only when `from` is earlier than the API's oldest row, and only those overlapping the range.
- **ubank:** `fromDate`/`toDate` from the range (default `2008-01-01` / tomorrow-UTC as today).
- **Tangerine:** pass the range as its existing period from/to. **CTFS:** only billing periods overlapping the range; posted/authorized rows filtered.

### Reconciliation
- Balance checks and `BALANCE_ADJUSTMENT` rows run only for a full-history range. For a ranged export each module logs `"<account>: balance check skipped (partial export)"`.

### Per-account fetch status (needed so a failure never advances the date)
- `fetchTransactions(..., ranges)` returns `{ records, status }` instead of a bare array, where `status[accountId] = 'complete' | 'partial' | 'failed'`. *(my call — required by the anti-goal "a ranged export silently missing rows")*
  - `complete`: every API window/cycle and every needed statement for that account succeeded (zero rows in range is still complete).
  - `partial`: something for that account failed but other data came back (a window, a statement PDF, pending rows, CTFS posted/authorized/statement calls).
  - `failed`: nothing usable for that account.
- `common.js` passes `status` back to the panel with the records; the panel logs any non-complete account clearly. Modules that today `log` and continue on a sub-failure mark the account `partial` at that point.

### Remembering the last export
- Stored in `chrome.storage.local` (the `storage` permission already exists) under `lastExport:<bankId>:<accountKey>` → `{ date: 'YYYY-MM-DD', at: <ISO timestamp> }`.
- `accountKey` is a stable identifier, not necessarily the panel's account `id`: each module adds `exportKey` to its account objects. Default `exportKey = id` (TD `accountKey`, BMO account number, ubank/Wealthsimple ids — TD keys were identical across two logins on 2026-11-21); **CTFS uses the card's last 4 digits**, because its `id` (`transientReference`) is per-session. *(my call)*
- Written **only after the CSV download succeeds**, and only for accounts whose status is `complete`. `date` = the export's `to` (or local today for an open range).
- The stored date **never moves backwards**, and a Custom export advances it only if its `from` is on or before the stored date (so a Custom range can never leave an unexported gap behind the stored date). Full-history exports always set it. *(my call)*
- "Since last export" `from` = stored `date` minus 7 days. An account with no stored date falls back to full history, and the panel says so next to the account.

### Panel UI
```
Timeframe:  (•) Since last export   ( ) Full history   ( ) Custom  [From ____] [To ____]
Accounts:
  [x] TD EPREMIUM SAVINGS ACCOUNT   PDA   last export 2026-11-21
  [x] TD ALL-INCLUSIVE BANKING PLAN PDA   never exported — full history
```
- Default selection: "Since last export" when any listed account has a stored date, else "Full history". The choice persists per bank (`timeframe:<bankId>`).
- The CSV filename gets the range: `<bank>_transactions_<from|start>_to_<to|today>.csv`.

## Left to the builder

- Exact markup/CSS of the timeframe control (match the existing panel styles).
- Whether a module can push `from` into the bank's API or must fetch the containing window and filter; either is fine as long as rows outside the range are dropped and no in-range row is lost.
- Test coverage per module using the existing `tests/helpers/load-bank.mjs` harness (fixtures, not live calls), plus a live spot-check per bank where a session is available.
