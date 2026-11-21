# ING Australia Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Export ING Australia accounts (all published history, labelled adjustment for older) with timeframe support.

**Architecture:** A page-world script signs ING's JSON calls with the app's own key; `content/ing.js` lists accounts through it and downloads each account's CSV export via the unsigned form endpoint.

**Tech Stack:** Plain extension JS, `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-21-ing-support-design.md`

## Global Constraints

- Bank id `ing`; `source: 'ing'`; currency `AUD`; host `https://www.ing.com.au/*`.
- Paths accepted by the page script: `/api/` prefix only; the token never leaves the page script.
- IDs `ing_<last4>_<yyyymmdd>_<amountCents>_<balanceCents>` (+ `_2`…).
- Adjustment description: `Balance before the earliest transaction ING publishes online (7-year limit)`.
- Session error text: `ING: not logged in or session expired. Reload ING, log in, then try again.`

## Review Focus

- A logged-out page (no token) stops the export — Task 1 `ing: no session is fatal`.
- XML/HTML error page from the export endpoint is a session error, not an empty account — Task 1 `ing: html export response is fatal`.
- A running-balance break marks the account partial — Task 1 `ing: balance chain break marks partial`.
- Range bounds are widened by a day and trimmed back — Task 1 `ing: range widens filter dates and trims rows`.
- Debit values may be negative or positive in the CSV; amount sign must come from the column — Task 1 `ing: amount sign comes from the column`.

---

### Task 1: ING client and page script

**Files:** Create `content/ing.js`, `content/ing-page.js`, `tests/ing.test.mjs`; Modify `content/common.js` (`detectBank`).

**Interfaces:** `BE.banks.ing.pageCall({kind, path, body?, fields?}) → Promise<{status, body} | {error}>` (tests replace it); `parseCsv(text) → [{date, description, amountCents, balanceCents}]` oldest first; `fetchAccounts(log)`; `fetchTransactions(accounts, log, setProgress, ranges) → {records, status}`.

- [ ] Step 1: Failing tests: `detectBank returns ing`; `ing: accounts from the dashboard` (closed skipped, name `… last4`); `ing: parseCsv converts dates, amounts and order`; `ing: amount sign comes from the column`; `ing: full export reconciles with a labelled adjustment`; `ing: adjustment that is not the opening balance marks partial`; `ing: balance chain break marks partial`; `ing: range widens filter dates and trims rows`; `ing: no session is fatal`; `ing: html export response is fatal`; `ing: repeated rows get distinct ids`.
- [ ] Step 2: `node --test tests/ing.test.mjs` → FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: `node --test tests/` → PASS.
- [ ] Step 5: Commit `feat(ing): ING Australia client`.

### Task 2: Wiring and live verification

**Files:** Modify `manifest.json`, `manifest-chrome.json`, `sidepanel/banks.js` (ing → supported; test list updated).

- [ ] Step 1: Wire; `node --test tests/ && ./scripts/build.sh` → PASS.
- [ ] Step 2: Live (Chrome for Testing, ING tab) through the redesigned panel: full export → both accounts complete, totals = balances, one labelled adjustment each equal to the pre-horizon balance; custom 30 days → no adjustment; switch to Banks mid-fetch and back; Save log; ING shows "Last export today".
- [ ] Step 3: Commit `feat(ing): wire ING into manifests and directory`.
