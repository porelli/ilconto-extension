# Usability assessment of the extension (2026-11-29)

The user asked (2026-11-29): "can you also do a usability test on the extension?", after the
assessment of Il Conto's web UI (Il Conto's
`docs/superpowers/notes/2026-11-29-usability-assessment.md`, whose method and format this
follows). What they hit with the extension so far, all fixed or in progress: the pause menu
opened tiny and wasn't in the side panel; "The operation was aborted" with no resume; no way to
see which domains a run contacted or blocked, or who owns them; each adapter's details hard to
find; no export of the current site from the side panel; a rebuilt extension running stale
code; sign-in lost during an export; Loblaw failing with an unclear message. This note measures
the extension on main (a1bd155) in both browsers, ranks what was found, records the small fixes
made on `docs/extension-usability`, and gives a one-paragraph design for each large one, for the
user to approve.

## How it was measured

- **Harness:** `tests/browser/usability/` (`run.mjs`, `audit.mjs`, `report.mjs`; `npm run
  usability`), on the browser tests' own launcher, test build and synthetic sites
  (`tests/browser/`): Chromium (Playwright's build) and Firefox (the system's, WebDriver BiDi),
  headless. It is measured, never asserted, and no suite picks it up. Results and screenshots go
  to `usability-results/` (git-ignored); screenshot names below are `<browser>/<name>.png`.
- **Data:** synthetic only. Il Conto's three examples served at once (Example Bank, Example
  Broker, Example Store), a stand-in Il Conto on 127.0.0.1 (`tests/browser/ilconto.mjs`), and a
  synthetic RDAP registry. The site "you are on" is Example Broker's: the test build bundles the
  tests' own adapters, eleven of which share `bank.example` with Example Bank, which would
  inflate the bank's popup with eleven "Details of" links no person has.
- **Surfaces:** the popup at its width (340x600), the side panel (360x860, and 320 px for
  reflow), the sources page, the adapters page, an adapter's Details page (1280 and 320 px) and
  the catalogue (1280x900), in light and dark, in the states the tasks leave them (fresh,
  pairing, with sources, after a run, paused, signed out, site changed, Il Conto down, stale
  build). Each: axe-core 4.14 (WCAG 2.0 to 2.2 A and AA, and best practice), visible targets
  under 24 px (text links inside a sentence excepted), focus not seen over 30 Tab presses,
  sideways scrolling, a screenshot.
- **Tasks:** done as a person does them, by clicks, fields and keys on the pages, counted and
  timed; what a test can only set up (the person signing in on the site, approving on Il Conto,
  choosing files in the file picker) counts as one action each.
- **Yardsticks:** Nielsen's ten (H1 visibility of status ... H10 help), WCAG 2.2 AA (2.1.1
  keyboard, 2.4.7 focus visible, 1.4.3 contrast, 2.5.3 label in name, 2.5.8 target size,
  1.4.10 reflow), and plain words that say what to do next (every "not set up" or error state
  says where it is fixed, or who can fix it).
- **Caveats:** headless; the popup and the panel are opened as tabs at their sizes (a real
  popup sizes itself to its content). Seconds are the script's: they show where the extension
  makes a person wait, not reading time. Firefox's axe found three contrast failures in two
  states (a dark text on a light ground) that are the theme switching under it: not counted.

## Baseline (main a1bd155, before the fixes)

| Task | Surface | Chromium actions | Chromium s | Firefox actions | Firefox s | Notes |
|---|---|---|---|---|---|---|
| T1 Connect to Il Conto (pairing) | side panel | 3 | 5.2 | 3 | 10.5 | Address, Connect, approve there; while waiting it still says "Not connected" |
| T5 Add the site you're on as a source | side panel | 1 | 0.7 | 1 | 0.7 | "Add as a source" under On this site |
| T5b Add two sources by the form | side panel | 9 (3 clicks, 6 fields) | 0.9 | 9 | 0.9 | Adapter, page, first day each |
| T3 Export the site you're on, to Il Conto | side panel | 3 | 1.3 | 3 | 1.3 | Two boxes set, Export now |
| T3b Export the site you're on, as files | side panel | 3 | 1.3 | 3 | 1.4 | |
| T4 Update all, to Il Conto | side panel | 2 | 2.0 | 2 | 2.8 | |
| T6 What a run contacted and blocked, who owns a domain | side panel | 2 | 1.8 | 2 | 1.7 | Network section, Who owns it?, Ask |
| T2 Pause on the site for an hour, resume | popup | 3 | 1.3 | 3 | 1.3 | |
| T2b Pause everywhere until resumed, resume | popup | 3 | 1.3 | 3 | 1.3 | |
| T2k Pause on the site by keyboard, resume | popup | 4 keys | 0.8 | 4 keys | 0.8 | Tab, Tab, Enter; the focus lands on Resume |
| T7 Read an adapter's details | popup | 1 | 1.9 | 1 | 2.0 | "Details of Example Broker" |
| T8 Approve an update that adds a domain | adapters page | 3 | 4.7 | 3 | 4.7 | From the popup; files, Approve and update |
| T9a Recover from being signed out | side panel | 4 | 4.3 | 4 | 5.9 | Run, Sign in, sign in there, Export again |
| T9b Understand a site that changed | side panel | 1 | 2.0 | 1 | 12.4 | Says the adapter needs an update, not who updates it |
| T9c Recover from Il Conto not answering | side panel | 2 | 3.1 | 2 | 11.6 | "didn't answer (Failed to fetch)", no next step |
| T9d Export to an Il Conto too old | side panel | 5 | 3.6 | 5 | 4.0 | Works: the extension leaves out what it doesn't take |
| T9e Recover from a stale build | side panel | 0 | 2.6 | 0 | 3.0 | Said in the panel and the sources page, not the popup |
| T10 Undo removing a source | side panel | 6 (no undo) | 1.1 | 6 | 1.0 | Remove has no confirm and no undo: added again by hand |

Altogether the 18 tasks took 55 actions in each browser. Surfaces: axe found on every page `page-has-heading-one` (titles are `h2`), the build line's
contrast 4.47:1 (popup, panel, Details), "label in name" on Export now, Add as a source and Who
owns it? (WCAG 2.5.3), two landmarks named "On this site" in the panel and the Network groups'
names repeated per adapter, and a 17 px "Cancel" under the pairing code (2.5.8). Targets under
24 px: the link-style buttons (17 px: Remove, Export everything again, Cancel, Catalogue,
Adapters), every `<summary>` (14 to 15 px: What's this?, Add a source, the adapters page's 31
"Domains in ...'s last run"), the checkboxes (13 px, saved by their labels' spacing). Focus was
visible on every control tabbed in Chromium; in Firefox seven controls of the panel after
Update all showed none (re-measured below). No page scrolls sideways in Chromium; the popup
scrolls 12 px sideways in Firefox once it is taller than its window (its 340 px body plus the
scrollbar).

## Findings, ranked

Severity: **blocker** (the task can't be done as asked), **major** (done, at a real cost in
time, errors or trust), **minor**. Size: **small** (a label, a link, a size, one component's
wording or state) or **large** (a surface's structure, a flow, all the extension's strings).

| # | Surface | Task blocked | Severity | Evidence | Proposed fix | Size | State |
|---|---|---|---|---|---|---|---|
| 1 | Popup | See what a run contacted (T6), on the site you're on | major | On Example Broker the popup's "Domains during the last run" shows Example Store's run, the last of any site (H2, H4): `popup-after-run-light.png`; the panel shows the tab's site's | The popup shows the last run of the tab's site's adapter, else the last of any, saying whose | small | **fixed** |
| 2 | Sources (panel, page) | Recover from Il Conto not answering (T9c) | major | "Not sent to Il Conto: Il Conto at http://127.0.0.1:… didn't answer (Failed to fetch)" (Firefox: "NetworkError when attempting to fetch resource."): the browser's words, no next step (H9); the shared line above says "Il Conto couldn't import it" though it never got the data: `panel-ilconto-down-light.png` | Say what to check and what to press: "Il Conto at … didn't answer: check that it is running and that this computer reaches it, then press Export again.", in English and French, by the error's code. The shared line is Il Conto's `@ilconto/source-pages` (an `unreachable` reason there) | small (+ Il Conto) | **fixed** (the extension's line) |
| 3 | Sources (panel, page) | Undo removing a source (T10) | major | "Remove <source>" is a link next to "Export everything again", with no confirm and no undo: putting it back is 6 actions (adapter, page, first day) (H3, H5) | "Removed <source>. Undo" in the status line; Undo adds it back with its page and first day | small | **fixed** |
| 4 | Sources (panel, page) | Understand a site that changed (T9b) | major | "the site changed · The adapter needs an update. The accounts table is gone." and "Export again": nobody is named who updates it, nor where to look (the "who can fix it" rule) | A line that says its maintainer updates it, with "Details of <adapter>" (who maintains it, its version) | small | **fixed** |
| 5 | Sources (panel, page) | Connect to Il Conto (T1), export to it (T3, T4) | major | Unconnected, "To Il Conto" is a disabled box whose hint says what it does, not why it is off or where to connect ("Your Il Conto" is the last section, below Update all): `panel-fresh-light.png` | While not connected the hint says "Connect to your Il Conto first, under Your Il Conto below." (en, fr), in Update all and On this site | small | **fixed** |
| 6 | Sources (panel, page) | Connect to Il Conto (T1) | minor | While the code waits for approval the state above it still says "Not connected. Connect the extension …" (H1): `panel-pairing-light.png` | "Waiting for you to approve the extension on <address>." | small | **fixed** |
| 7 | Popup | Open the panel, Update all | major | The two buttons come after the tab's domains and the last run: at 340x600 they are 1,500 px down (Firefox) and 2,400 px with a bank's run (H6, H7): `popup-after-run-light.png` | Both right after the pause, before the domains | small | **fixed** |
| 8 | Popup | Update all | minor | The popup's "Update all" opens the sources page in a tab; it updates nothing itself, so its name says what the panel's button does (H2, H4) | "Update all…", described as "Opens your sources, to update them all" | small | **fixed** |
| 9 | Sources | Update all with no sources | minor | Pressed with no sources it does nothing and says nothing (H1) | "You have no sources yet: add one under Your sources first." | small | **fixed** |
| 10 | Every page | Screen reader | minor | No `h1`: each page's title is an `h2` (axe page-has-heading-one, everywhere); the panel has two landmarks named "On this site" (the export block and the pause); the Network groups repeat "Contacted (1)" per adapter | Titles `h1` (looks unchanged); the export block "Export this site"; the groups named with their adapter | small | **fixed** |
| 11 | On this site, Network | Screen reader, voice control | minor | WCAG 2.5.3: the buttons' names don't start with what they show: "Export now" is named "Export Example Broker now", "Add as a source" "Add Example Broker as a source", "Who owns it?" "Who owns broker.example?" | Names that start with the visible words: "Export now: Example Broker", "Add as a source: Example Broker", "Who owns it? broker.example" | small | **fixed** |
| 12 | Popup, panel, Details | Read the build line | minor | Its grey on the page's ground is 4.47:1 (WCAG 1.4.3 asks 4.5) | One shade darker | small | **fixed** |
| 13 | All | Press small controls (WCAG 2.5.8 as the yardstick) | minor | Link-style buttons 17 px tall (Remove, Export everything again, Cancel under the code, which axe fails), every `<summary>` 14 to 15 px | Link-style buttons and summaries at least 24 px tall | small | **fixed** |
| 14 | Popup, Firefox | Read the popup | minor | Taller than its window, the popup scrolls 12 px sideways (its 340 px body and the scrollbar; WCAG 1.4.10) | The body's width inside the scrollbar (`width: auto` past the popup's own width) | small | proposed (not done: unverified in a real popup) |
| 15 | Popup | Recover from a stale build (T9e) | minor | The panel and the sources page say "Reload the extension", the popup (the first thing a person opens) doesn't | The same notice and button in the popup | small | **fixed** (2026-12-02) |
| 16 | All but On this site | Use it in French | major | The extension's own words are English in a French browser: the pause, the popup, the sources page's own lines, Network, the adapters, Details and catalogue pages; only the shared pages' words, "On this site" and the stale notice are in French | Design A | large | design |
| 17 | Details | Read an adapter's details (T7) | major | It opens on who made it and two SHA-256s; what it reaches, sends and produces comes after, its last run after 180 lines of its code (H8): `details-broker-after-run-light.png` | Design B | large | design |
| 18 | Popup, panel | Approve an adapter update that adds a domain | major | A catalogue update that asks for more waits "for your approval" only on the catalogue page: nothing in the popup, the panel or the adapter's Details says one waits (H1). A local adapter's update is approved on the adapters page (3 actions), which is fine | Design C | large | design |
| 19 | Sources | Export by a source's "Run" | minor | A row's "Run" sends where Update all's two boxes, further down, say: the title "Run Example Bank: save files" tells it afterwards (H1) | Design D (with 20) | large | design |
| 20 | Side panel | First use | minor | The panel opens on two "On this site" blocks, then sources, Update all, and the connection to Il Conto last: the order of use (connect, add sources, update) is upside down for a first run (H6) | Design D | large | design |
| 21 | Sources | Recover from Il Conto not answering | minor | The shared progress line says "failed · Il Conto couldn't import it" for data Il Conto never received | An `unreachable` reason in Il Conto's `@ilconto/source-pages` ("Il Conto didn't answer"), pinned here after | small (Il Conto) | **fixed** (2026-12-02) |
| 22 | Sources | Any | minor | Each source row shows "Sign in" even when the site is signed in (the shared row's) | In the shared row, "Sign in" only after a run that ended signed out | small (Il Conto) | **fixed** (2026-12-02) |
| 23 | Adapters page | Find an adapter | minor | 31 adapters in one list, no search or filter by country or kind | A filter box (name, institution, country) | small | **fixed** (2026-12-02: name or domain, origin, needs an update) |
| 24 | Network, Details | See who a domain is (third parties) | minor | Not tested: declared third parties are being built (feat/declared-third-parties). The Network rows and Details' "Domains it may reach" should say "a third party the adapter declares: <who>, <why>" next to the institution's own, and the approval of an update should list a new third party as it lists a new domain | Note for that branch | | note |

What worked well, for balance: the pause is 3 actions and 4 keys, the focus lands on Resume
after pausing, and the popup says plainly what is paused, where and until when; adding the site
you're on is one click; exporting it is three; signed out is said with "Sign in" (which opens
the site) and "Export again"; an Il Conto from before the capabilities list still takes the
export, the extension leaving out what it doesn't know; the stale build is said with its
button; "Who owns it?" asks first and answers in two clicks; an update adding a domain names the
domain before you approve it. No page scrolls sideways in Chromium and focus shows on every
control tabbed in Chromium.

## Designs for the large ones (for the user to approve)

**A. The extension in French, everywhere.** The extension's own words move into one table per
component, `en` and `fr`, as `runner/here-ui.js`'s `WORDS` and `runner/export-page.js`'s `STALE`
already are, chosen by the shared pages' `languageOf()` (the browser's language, else English),
with each section marked `lang`. The static HTML keeps no text of its own (ids only, filled at
load), and a unit test walks every component's table, asserting each key has both languages and
the same placeholders. The background's messages that reach the person (run errors, notices,
send errors) carry a code and their values, worded by the page, so they follow the page's
language too. Order: popup and pause (what a person sees first), the sources page's lines and
Network, then the adapters, Details and catalogue pages. Expected: a French browser sees no
English but the adapters' own names and the sites' words.

**B. A Details page that answers "what does it do" first.** At the top, one plain block: "Reads
<what it produces> from <institutions>, reaching only <n> domains; it may send <writes or
nothing>; it needs your trust for <capabilities>", then its last run (when, how it ended, the
three counts, a link down to its domains), then the sections as they are; who made it and the
SHA-256s move down beside its code, and the code is folded ("Show its 183 lines"), the Copy
button outside the fold. A short "On this page" list of links to each section helps the
keyboard and screen readers. Expected: what it reaches and produces in the first screen at 1280
and 320 px, its last run without scrolling past the code.

**C. Updates that wait for approval, where a person looks.** The background keeps a count of
catalogue entries whose update waits for approval (already known when the repository is
refreshed). The popup and the panel show "1 update waits for your approval" with "Review", which
opens the catalogue at that entry; the adapter's Details page shows the same over its domains;
the toolbar badge shows a dot. The approval lists what it adds (domains, writes, capabilities,
third parties) first, then the rest. Expected: a waiting update seen within one click of the
popup.

**D. A side panel in the order of use.** One "On this site" block holding the pause and the
site's export (today two blocks with one title); then, until the extension is connected, "Your
Il Conto" right under it (afterwards, folded into one line "Connected to <address>, Disconnect"
at the panel's foot); then the sources, each row's Run choosing where in its own small menu (To
Il Conto, Save files), and Update all with its two boxes under the list it updates. Expected: a
first run reads top to bottom as connect, add, update; a row's Run says where it sends before
it runs.

## Fixes made on this branch

Each with its unit tests (100% of the touched files' lines) and, where a flow changed, its
browser test; English and French for every new or changed string of a component that already
speaks both, and both for the new lines of the others (`runner/export-page.js`'s `WORDS`,
`runner/popup.js`).

- **Sources** (`runner/export-page.js`, `runner/export-all.js`, `runner/background.js`; the
  panel's and the sources page's `be-src-status`): Il Conto not answering says what to check
  and what to press, by the send failure's code (`send_code`), never the browser's words; a
  site that changed says only its adapter's maintainer fixes it, with "Details of <adapter>";
  Remove says so with "Undo: put <source> back" (the focus on it), which puts the source back
  as it was, its page, first day and last exports, in its place (`export-source-restore`); To
  Il Conto, off until connected, says where it is turned on; a code waiting for approval says
  so; Update all with no source says where sources come from. Unit tests
  (`runner-export-page`, `runner-export`, `runner-background`), browser test: Remove then Undo
  (`sources.e2e.mjs`).
- **Export this site** (`runner/here-ui.js`): the panel's export block no longer shares "On
  this site" with the pause; its buttons are named "Export now: <adapter>" and "Add as a
  source: <adapter>" (WCAG 2.5.3); To Il Conto off says why. (`runner-here-ui`,
  `sources.e2e.mjs`.)
- **Popup** (`runner/popup.js`, `popup.html`, `popup.css`, `runner/activity-ui.js`): the run
  card shows the last run of the tab's site's adapter, else the latest of any (`forSite`);
  Open the panel and "Update all…" (titled "Opens your sources in a tab, to update them all")
  right after the pause. (`runner-popup`, `runner-activity`; browser tests in `details.e2e.mjs`
  and the keyboard order in `pause.e2e.mjs`.)
- **Accessibility** (`sidepanel/panel.css`, `runner/export.css`, the pages' HTML,
  `runner/pause-ui.js`, `runner/activity-ui.js`, `runner/adapter-details.html`): every page's
  title an `h1` and its headings in order (the pause h2, Network h2, its cards h3, their boxes
  h4); "Who owns it? <domain>" and "Not now: don't ask about <domain>"; each run's boxes named
  with their run (no two landmarks of one name); the code block a named group, not a second
  landmark; link-style buttons, header links, run links and every summary 24 px tall, the
  destination boxes 20 px with their spacing; the build line 4.5:1.

Not done, and why: #14 (Firefox's popup 12 px sideways) only shows in a fixed 340 px
viewport; a real popup sizes itself to its content, so the fix couldn't be checked there; #15
(the stale notice in the popup) wants the stale check shared out of `runner/export-page.js`
first, with Design A's word tables.

## After the fixes

The same run on the branch (`usability-results/after/`), both browsers.

| Task | Before → after (both browsers) | What changed |
|---|---|---|
| T1 Connect to Il Conto | 3 → 3 | while waiting it says "Waiting for you to approve the extension on <address>" |
| T5, T5b Add sources | 1 → 1, 9 → 9 | |
| T3, T3b Export the site you're on | 3 → 3 | To Il Conto, when off, says where to connect |
| T4 Update all | 2 → 2 | with no source it says where sources come from |
| T6 Contacted, blocked, who owns it | 2 → 2 | in the popup, now the tab's site's run (it showed another site's) |
| T2, T2b, T2k Pause and resume | 3, 3, 4 keys → the same | |
| T7 Read an adapter's details | 1 → 1 | |
| T8 Approve an update adding a domain | 3 → 3 | |
| T9a Signed out | 4 → 4 | |
| T9b Site changed | 1 → 1 | now says only the adapter's maintainer fixes it, with its Details |
| T9c Il Conto not answering | 2 → 2 | now says what to check and to press "Export <source> again", no "Failed to fetch" |
| T9d Il Conto too old | 5 → 5 | |
| T9e Stale build | 0 → 0 | still not said in the popup (#15) |
| **T10 Undo removing a source** | **6 → 2** | Remove, Undo: its page, first day and last exports back |

Altogether 55 → 51 actions in each browser; the rest of the gap is in the large designs.
Seconds are within the script's noise but for the tasks that audit a surface on the way (T2,
T6, T7, T8), which take 0.4 s more each for the audit's longer wait past the theme's
transitions.

Surfaces, the same 48 states in each browser:

| | Before | After |
|---|---|---|
| States with an axe finding (Chromium / Firefox) | 48 / 48 | **0** / 5 |
| axe findings (Chromium / Firefox) | 110 / 111 | **0** / 5 |
| Visible targets under 24 px (Chromium) | 554 | 74 |
| Focus not seen, of controls tabbed (Chromium / Firefox) | 0 of 161 / 7 of 153 | 0 of 163 / 7 of 155 |
| States scrolling sideways (Chromium / Firefox) | 0 / 8 | 0 / 8 |

Firefox's five are the contrast readings taken while the theme switched (a light text on a
dark ground, in two states), as in the baseline's caveat; its seven unseen focuses are the
seven controls of one state, whose page wasn't the focused one when tabbed (the same controls
show their focus in Chromium and in Firefox's other states). The 74 targets left under 24 px:
the destination checkboxes (20 px, with the spacing that passes WCAG 2.5.8; axe finds none),
the file input of "Add a local adapter" and the catalogue's two text fields (21 px). The 8
sideways states are the Firefox popup's 12 px (#14).

One more fix came from the re-measure: the sources page drew its list twice as it opened and
again at each export's end, so a Run button a person had reached could lose its element (the
Network browser test failed 2 runs in 3 in Firefox on this branch, 0 in 3 on main), and a page
typed under Add a source went back to the adapter's own. It now draws the list again only when
it changed (`runner/export-page.js`, a unit test).

Gates on the branch: `npm run lint`, `npm run check:pin`, `npm run coverage` (752 tests, 100%
of lines), `npm run build`, and the full browser suite in Chromium and Firefox (415 tests, 414
pass, 1 skipped: the real Il Conto's, without `ILCONTO_BIN`).

## Designs B, C and D, and the word tables (2026-11-29)

The user approved designs B, C and D on 2026-11-29 and, instead of A, asked to "prepare the
instance to support separate language strings". Built on `feat/ux-designs`: ADR-1095 (B, C, D)
and ADR-1096 (the extension's words in `_locales/<lang>/messages.json`). The harness gained
three measures and two tasks for them: where the side panel's address field for Il Conto is
(T1), where the Details page puts what an adapter reaches, its last run and its code (T7), T11
"See and approve a catalogue update that waits for approval" (from the popup: Review, else the
panel's ☰ and the entry's "Review the update"), and T12 "Run one source as files" (its row's
Run, with Update all's boxes left on To Il Conto). The same harness ran on main (28d81eb,
"before") and on the branch ("after"), both browsers.

| Task | Before → after (Chromium; Firefox the same) | What changed |
|---|---|---|
| T1 Connect to Il Conto | 3 → 3; its address field 878 → 540 px down the panel (Firefox 958 → 580) | D: Your Il Conto right under On this site until connected |
| T7 Read an adapter's details | 1 → 1; what it reaches at 493 → 131 px, its last run at 2,121 → 240 px (Firefox 526 → 132, 2,199 → 247) | B: both in the first 900 px screen; the code folded, at 2,552 px |
| **T11 Approve a catalogue update that waits** | **4 → 2**, 6.1 → 2.3 s; the popup said nothing → "1 adapter update waits for your approval: Example Bank. Review" | C; the badge says "1" (Firefox; Chromium's showed the unseen notice's "!", which comes first) |
| **T12 Run one source as files** | **3 → 2**; where it sends asked before it runs: no → yes | D: the row's Run menu, Update all's boxes untouched |
| T9a Signed out, T9b Site changed (a source's Run) | 4 → 5, 1 → 2 | D: a source's Run asks where it sends (one press more each) |
| The rest | the same | |

Altogether 56 → 55 actions in each browser over the 20 tasks. Surfaces, the same 48 states:
Chromium still 0 axe findings and every tabbed control's focus seen (179 reached); Firefox's
axe findings are the same contrast readings taken while the theme switched (11, was 10: the
pairing state's "Open the approval page" now sits where "Update all" was), and its unseen
focuses (20 of 185, was 7 of 155) are all in two states whose page wasn't the focused one when
tabbed (the same controls show their focus in Chromium and in Firefox's other states). T6
("Who owns it?") couldn't find its button in either run, on main as on the branch: a harness
selector to update, not a change of these designs.

## The small ones left (2026-12-02)

On `fix/usability-15-21-22-23`, with Il Conto's `fix/source-pages-unreachable-signin`
(a81b49899, pinned here):

- **#15** The popup says "Reload the extension" when it and the background run different
  builds, first, as the side panel and the sources page do: the check is shared out of
  `runner/export-page.js` into `runner/stale-ui.js`, which all three load
  (`runner-stale-ui`, `runner-popup`; browser test `build-info.e2e.mjs`).
- **#21** Il Conto not answering is the shared pages' `unreachable` reason ("failed · Il Conto
  didn't answer"; "Il Conto n'a pas répondu"), apart from `import_failed`, for data Il Conto
  never got. A request to Il Conto now gives up after 90 seconds (an import, which Il Conto
  may still be working through, and an AI build step after ten minutes; imports amended
  2026-12-02) and counts as not answering, with "didn't answer within 90 seconds"
  (`runner-ilconto`, `runner-export`).
- **#22** A source's "Sign in" shows only after a run that ended signed out: the shared row's
  `sign_in_when: "signed_out"`, which the extension sets. Il Conto's own Sources page keeps
  it always (`always`, the default): there "Sign in" keeps a session for the first run
  (`runner-export-page`, browser tests `sources.e2e.mjs` and `export.e2e.mjs`).
- **#23** The adapters page has a filter above the list: by name or domain, by where an
  adapter comes from (bundled, Il Conto's catalogue, each of someone's repositories, your
  local ones) and only those that need an update (one waits for your approval, or the last
  run found the site changed), each flagged so. It hides entries, so their domains still
  follow a run (`runner-adapters-page`; browser test `adapters-filter.e2e.mjs`). Country is
  left out: no adapter summary carries one yet.
