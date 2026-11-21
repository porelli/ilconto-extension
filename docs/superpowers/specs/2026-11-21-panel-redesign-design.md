# Side panel redesign — design

## Intent

Exports are a round across ~12 banks in two countries. The panel should make
the next bank one click away and show which banks are due, and look modern.
Approved by the user from mockup A ("soft light": cards, rounded, roomy), plus
a dark variant.

## What the user asked for

- A more modern look (mockup A).
- A bank directory: grouped by country, a search field, each bank opens its
  login page **in a new tab**.
- Light and dark themes: follow the system setting, with a toggle.
- The full log stays visible, with Copy and Save (download as a .txt file).
- (My proposal, accepted) The directory is always reachable via a **Banks**
  tab next to **Export**; it is the main screen when no bank is detected; each
  bank shows when it was last exported.

## Non-goals

No change to export logic, messaging, storage keys or bank modules. No
framework or build step (plain HTML/CSS/JS, Firefox MV2 sidebar + Chrome MV3
side panel).

## Approaches

1. **Restyle in place + a small pure module for the directory (chosen).**
   Keep `panel.js`'s flow and element ids; new `sidepanel/banks.js` holds the
   bank registry and pure helpers (filter/group, last-export summary,
   relative dates) so they're unit-tested; CSS rewritten with variables for
   both themes.
2. Rewrite the panel as components (web components / a micro-framework):
   cleaner long-term, but rewrites working, tested export flow for no user
   gain.
3. Separate "directory" page: loses the one-click switch inside the panel.

## Design

- **Header**: app mark, title ("Bank Extract" or the detected bank's name),
  tabs **Banks** / **Export** (pill style), theme toggle (System → Light →
  Dark, icon button; stored as `theme` in `chrome.storage.local`). Busy state
  keeps a subtle animated indicator.
- **Banks tab**: search input (filters by bank name, country and aliases,
  case-insensitive; empty groups hidden; "No banks match"); groups 🇨🇦 Canada,
  🇦🇺 Australia; each bank a card: coloured badge, name, "Last export N days
  ago" / "today" / "Never exported" (bank-level = most recent date over its
  stored accounts), "Open ↗" which calls `chrome.tabs.create({ url })`.
  Banks not yet supported (ING, Canada Life, Vanguard, AustralianSuper) show
  "Coming soon" and still open their login page. The detected bank is
  marked "Current". Dates older than 30 days are highlighted as due.
- **Export tab**: the existing sections as white (dark: raised) panels —
  Accounts (checkbox rows with the last-export line), Timeframe as a segmented
  control (same radio inputs, restyled) + custom dates, progress, Fetch
  transactions / Download CSV buttons, status, and the Log: the full session log (never truncated), scrollable, with an Expand toggle that gives it the full panel height, and Copy / Save / Clear; Save downloads `bank-extract-log-<YYYY-MM-DD_HHMMSS>.txt` (Blob + `<a download>` from the panel page). When no bank
  is detected the Export tab shows a short "Open a supported bank" message
  with a link to the Banks tab.
- **Tab behaviour**: no bank detected → Banks tab; a bank detected → Export
  tab (unless the user switched tabs manually since the last detection).
- **Themes**: CSS custom properties on `:root`; `prefers-color-scheme: dark`
  by default; `data-theme="light|dark"` on `<html>` overrides.

## Bank registry (`sidepanel/banks.js`)

id, name, country (`CA`/`AU`), login URL, badge text, badge colour, status
(`supported`/`soon`), aliases. Login URLs: Wealthsimple
`https://my.wealthsimple.com/app/login`, TD `https://easyweb.td.com/`, TD
WebBroker `https://webbroker.td.com/`, BMO
`https://www1.bmo.com/banking/digital/ciam-mfe/login?lang=en`, Tangerine
`https://www.tangerine.ca/app/`, CTFS `https://www.ctfs.com/`, Canada Life
`https://my.canadalife.com/s/savings/your-portfolio`, ubank
`https://www.ubank.com.au/welcome`, CommBank
`https://netbank.web.commbank.com.au/banking`, ING
`https://www.ing.com.au/securebanking/`, Vanguard
`https://www.vanguard.com.au/personal/vanguardonline/client-dashboard`,
AustralianSuper `https://portal.australiansuper.com/`.

## Left to the builder

Exact colours/spacing within mockup A's style, icons (inline SVG/emoji), the
dark palette, copy of empty states.
