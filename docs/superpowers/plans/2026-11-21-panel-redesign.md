# Side Panel Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restyle the side panel (mockup A, light + dark) and add a Banks tab: a searchable, country-grouped directory that opens each bank's login page in a new tab and shows when each bank was last exported.

**Architecture:** Pure directory logic in a new `sidepanel/banks.js` (`globalThis.Banks`), unit-tested in the vm sandbox; `panel.html`/`panel.css` rewritten around the existing element ids; `panel.js` gains tab switching, directory rendering and the theme toggle without changing the export flow.

**Tech Stack:** Plain extension JS/HTML/CSS, `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-21-panel-redesign-design.md`

## Global Constraints

- Export flow, messages, storage keys `lastExport:<bankId>:<exportKey>` and `timeframe:<bankId>` unchanged; new key `theme` ∈ `'system'|'light'|'dark'`.
- Every existing element id used by `panel.js` keeps working.
- Links open with `chrome.tabs.create({ url, active: true })`.
- Theme: `prefers-color-scheme` when `system`; `document.documentElement.dataset.theme` set to `light`/`dark` otherwise.
- "Due" = last export older than 30 days.
- Log: full text kept (never truncated); Copy, Save (`bank-extract-log-<YYYY-MM-DD_HHMMSS>.txt`), Clear, Expand.

## Review Focus

- Search with no matches shows "No banks match", and clearing it restores all groups — Task 1 `filter hides empty groups`.
- A bank with several accounts shows its most recent export date — Task 1 `summarize keeps the latest date per bank`.
- Storage keys for other data (`timeframe:*`, `theme`) never count as exports — Task 1 `summarize ignores non-export keys`.
- An export run started on the Export tab keeps working if the user switches to Banks mid-fetch (progress continues, CSV still downloads) — Task 3 live check.
- Firefox MV2 sidebar renders both themes (no Chrome-only CSS/JS) — Task 3 build check.

---

### Task 1: Bank registry and directory helpers

**Files:** Create `sidepanel/banks.js`, `tests/banks.test.mjs`.

**Interfaces (Produces):** `globalThis.Banks = {`
- `LIST`: `[{ id, name, country:'CA'|'AU', url, badge, color, status:'supported'|'soon', aliases:[] }]` (values from the spec).
- `COUNTRIES`: `[{ code:'CA', name:'Canada', flag:'🇨🇦' }, { code:'AU', name:'Australia', flag:'🇦🇺' }]`.
- `group(list, query) → [{ country, banks }]` — case-insensitive match on name, aliases, country name; groups in `COUNTRIES` order; empty groups dropped.
- `summarize(storageItems) → { [bankId]: 'YYYY-MM-DD' }` — latest `date` among `lastExport:<bankId>:*` keys.
- `logFilename(date: Date) → 'bank-extract-log-YYYY-MM-DD_HHMMSS.txt'` (local time).
- `relative(date, today) → { text, due }` — `null` → `{ text:'Never exported', due:false }`; 0 days → `'Last export today'`; 1 → `'Last export yesterday'`; n → `'Last export n days ago'`; `due = n > 30`.
`}`

- [ ] Step 1: Failing tests: `registry has every supported bank id` (wealthsimple, td, td_webbroker, bmo, tangerine, ctfs, ubank, commbank — matching `BE.detectBank` ids); `group filters by name, alias and country`; `filter hides empty groups`; `summarize keeps the latest date per bank`; `summarize ignores non-export keys`; `relative dates and due flag`; `logFilename formats local date and time`.
- [ ] Step 2: `node --test tests/banks.test.mjs` → FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: `node --test tests/` → PASS.
- [ ] Step 5: Commit `feat(panel): bank directory registry and helpers`.

### Task 2: Panel markup, styles, tabs, directory and theme

**Files:** Modify `sidepanel/panel.html`, `sidepanel/panel.css`, `sidepanel/panel.js`; Modify `sidepanel/panel-storage.js` (`loadAll() → items` via `chrome.storage.local.get(null)`, `loadTheme()`, `saveTheme(theme)`); Modify `tests/panel-storage.test.mjs`.

**Interfaces:** Consumes `Banks.*` (Task 1). `panel.html` loads `banks.js` before `panel.js`.

- [ ] Step 1: Failing tests in `tests/panel-storage.test.mjs`: `theme defaults to system and is remembered`; `loadAll returns every stored item`.
- [ ] Step 2: run → FAIL; Step 3: implement storage functions → PASS.
- [ ] Step 3b: Rewrite `panel.html`/`panel.css` (header with tabs + theme button; `#be-view-banks` with search + `#be-bank-groups`; `#be-view-export` wrapping the existing sections; CSS variables, light default, dark via media query and `[data-theme]`); `panel.js`: `showView('banks'|'export')`, `renderDirectory()` (re-rendered on search input, on detection and after a download), theme cycle button, log Save (`logFilename(date) → 'bank-extract-log-YYYY-MM-DD_HHMMSS.txt'` exported on `Banks` for the test) + Expand, `showNoBank()` → Banks view + Export empty state (old hard-coded list removed), detection → Export view unless the user picked a tab since.
- [ ] Step 4: `node --test tests/ && ./scripts/build.sh` → PASS, built.
- [ ] Step 5: Commit `feat(panel): modern light/dark panel with bank directory`.

### Task 3: Live check

- [ ] Step 1: Reload the extension in Chrome for Testing; open `chrome-extension://<id>/sidepanel/panel.html` at 360px width: screenshot Banks (light, dark), search "ub" → only ubank, search "zzz" → "No banks match"; "Open ↗" creates a new tab with the login URL (close it after).
- [ ] Step 2: With the NetBank tab active: panel switches to Export, Fetch accounts + a 30-day export completes and downloads; switch to Banks mid-fetch and back — progress continues; CommBank shows "Last export today".
- [ ] Step 2b: Log Copy puts the full log on the clipboard; Save downloads the .txt with every line.
- [ ] Step 3: Firefox build contains `banks.js` and the new CSS (`dist/firefox/sidepanel/`).
- [ ] Step 4: Commit any fixes.
