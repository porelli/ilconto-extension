# Usability review of the extension (2026-12-11)

The user, about the app and the extension: "I think a lot is still a bit confusing, especially
regarding long pages, lot of text, sections that are not clearly separated and look like they
are all single one, possibly else". This review looks at every surface of the extension on main
(a0c8a7b, build 1.0.1.397) with that in mind. It changes no product code. It follows the
2026-11-29 assessment (`2026-11-29-extension-usability-assessment.md`), whose fixes are all on
main; this one is about structure, length and words more than single bugs.

"Add sources" is being reworked on `feat/add-sources-groups` right now (groups by country and
type, search and filters, then a "Yours" group of favourites). It is reviewed below as it is
today, but the fix plan leaves it to that branch.

## How it was done

- **Build:** `OUT=<own folder> scripts/build.sh` from main, and the browser tests' own test
  build (`tests/browser/extension.mjs`, a temporary folder, removed after each run).
- **Browsers:** Chromium (Playwright's build) and Firefox (the system's), headless, through the
  browser tests' launcher and synthetic sites: Il Conto's three examples (Example Bank, Example
  Broker, Example Store) and a stand-in Il Conto on 127.0.0.1. Synthetic data only.
- **Sizes:** the popup at 340x600, the side panel at 360x860 (and 320x700), full pages at
  1280x900. Each screenshot is the whole scrolled page, so its height is the page's length.
- **Captures:** the usability harness (`npm run usability`, `tests/browser/usability/`) in both
  browsers, plus a one-off script for what the harness doesn't reach: Update all running,
  waiting for a sign-in, done with one skipped; the sign-in banner on the site; Add sources once
  connected; the catalogue with a repository and its approval; the Build and Publish pages.
  140 screenshots in `~/ilconto-tools/usability/2026-12-11/extension/`:
  - `harness/chromium/`, `harness-firefox/firefox/`: the harness's 24 states, light and dark;
  - `extra/chromium/`, `extra/firefox/`: the extra states (file names start with `x-`).
  Names below are `<folder>/<file>`.
- **Measured too:** axe-core (WCAG 2.2 AA), small targets, focus seen over Tab, sideways scroll
  (the harness's audit), and the length of the extension's strings (`_locales/en`).
- **Caveat on the test build:** it bundles 13 test adapters that share `bank.example` with
  Example Bank, and 13 "Test: ..." entries in Add sources. Shots taken on the bank's tab
  (`x-panel-update-*`, `x-popup-bank-*`) are about 1,800 px longer than a real build would be.
  The findings below hold without them; lengths quoted are from the broker's tab unless said.
- **Harness upkeep:** three of its tasks no longer match the pages: T6 ("Who owns it?", its
  selector), T11 (the catalogue's "Review the update" button) and T9a (it waits out the sign-in
  wait, 67 s, then reports the tab closed). The extra script covered those states instead.

## What works

Accessibility basics are in good shape: axe finds nothing in any Chromium state (0 of 24), focus
shows on every control tabbed, nothing scrolls sideways in Chromium, pausing takes 3 actions or
4 keys. Errors now say what to do (Il Conto not answering, a site that changed, a stale build),
Remove has Undo, and the sign-in banner on the site (`extra/chromium/x-site-sign-in-banner.png`)
is short, clear and has its two actions. The problems are elsewhere: how much is on each surface,
how it is grouped, and the words.

## Top 10 problems, ranked

| # | Problem | Where | Severity | Evidence |
|---|---|---|---|---|
| 1 | **The side panel is one very long column.** Pause, Export this site, this tab's domains, Your Il Conto, Your sources, Add sources, Update all, its progress and Network are stacked in one scroll. Fresh it is 3,011 px (3.5 screens), after one Update all over 6,000 px (7 screens, capped). Nothing tells you where you are or what the panel is for first. | Side panel | major | `harness/chromium/panel-fresh-light.png`, `panel-updated-light.png` |
| 2 | **Update all's progress is out of sight while it runs.** It is drawn under the sources list and Update all's boxes. While a bank waits for you to sign in, the panel's first screen shows the pause and the site's block: nothing says a run is going, nor that it waits for you. The source rows above still say "Not run yet" while their source runs. When it ends the panel stays scrolled wherever you were. | Side panel, sources page | major | `extra/chromium/x-panel-update-waiting-viewport-light.png`, `x-panel-update-waiting-sign-in-light.png`, `extra/firefox/x-panel-update-done-viewport-light.png` |
| 3 | **Sections don't look like sections.** Headings are smaller and lighter than the text under them (11 px grey capitals over 13 px text), so the eye reads the body, not the titles. Within a card the sub-blocks ("Export this site", "This tab's domains", "The last run") are split by a hairline only, and the Network card holds cards in cards in cards. Consecutive items (several adapters on one site, results) have no gap between them. | Every surface (one shared style) | major | `harness/chromium/panel-sources-light.png`, `panel-updated-light.png` |
| 4 | **No single main action.** The fresh panel has four full-width indigo buttons (Export now, Connect, Add 1 source, Update all) and two full-width grey ones (Pause on ..., Pause everywhere) that look as important. Export now is primary before the extension is connected or the site is a source; Update all is primary with no sources. The sources page has five primaries. | Panel, sources page, popup | major | `harness/chromium/panel-fresh-light.png`, `export-fresh-light.png` |
| 5 | **Too much text, always shown.** The extension has 1,061 English strings, 8,478 words; 40 of them over 140 characters, the longest 471. They are shown as visible paragraphs, not folded: the Details page explains every empty section ("It names none: ..."), Publish opens on two paragraphs before its form, Your Il Conto's AI on a four-line note. | Details, Publish, catalogue, adapters page, panel | major | `harness/chromium/details-broker-after-run-light.png`, `extra/chromium/x-publish-light.png`, `harness/chromium/adapters-light.png` |
| 6 | **Jargon in the words a person reads first.** "Code adapter", "Where it runs: the extension", "For Canada" on every source; "the guard", "domains", "Outside the list", "user scripts", "Minisign public key", "SHA-256"; "The page holds no session" (signed out); "14 waiting for their account to be mapped" with no link to where that's done. | Source rows, results, Network, adapters page, catalogue | major | `extra/chromium/x-export-after-update-light.png`, `x-panel-update-done-skipped-failed-light.png` |
| 7 | **Source rows are dense and their actions scattered.** Each row has 6 lines of description and 5 actions in 3 rows (Details, Run, Select, Export everything again, Remove). Remove (destructive) and Export everything again (forgets history) look like Details, small purple links. Run is a grey button beside a link. | Panel, sources page | major | `harness/chromium/panel-sources-light.png`, `extra/chromium/x-export-after-update-light.png` |
| 8 | **Network details take over.** Every run's full request list is shown open, in the popup too: the popup after one run is 2,231 px (3.7 popups), the panel's Network one request per 50 px. In the first screen of the panel, "This tab's domains" shows three boxes that say "None." | Popup, panel | major | `harness/chromium/popup-after-run-light.png`, `panel-updated-light.png`, `panel-fresh-light.png` |
| 9 | **"The last run" under "On this site" is another site's.** The block keeps one notice for the whole extension, so on Example Broker's tab it says what Example Bank's run blocked, under the broker's name. | Popup, panel | major (misleading) | `harness/chromium/popup-after-run-light.png`, `panel-stale-light.png` |
| 10 | **Inconsistent with itself and with Il Conto.** The accent is indigo (`#4f46e5`) where Il Conto and the extension's own logo are teal (Il Conto's `--primary`, hue 178). Full pages are a fixed 720 px column on a 1280 px window, and their fields are unstyled (catalogue, Publish, Build: inputs flowing inline with their labels). Update all's To Il Conto / Save files is set apart in the panel and the sources page (the page shows Save files ticked after a run to Il Conto, above "Update all: to Il Conto"). | Full pages, panel vs sources page | minor to major | `extra/chromium/x-publish-light.png`, `x-build-light.png`, `x-catalogue-review-light.png`, `x-export-after-update-light.png` |

## The causes underneath

1. **One stacking layout for everything.** Each surface is a list of `.be-panel` cards in one
   column (`sidepanel/panel.css`, `.be-body`), and each component appends its block
   (`runner/pause-ui.js`, `here-ui.js`, `activity-ui.js`, `export-page.js`). Nothing decides
   what shows when: there are no views or tabs, no "only while running" or "only until set up"
   rules beyond Your Il Conto's move to the foot, and no sticky area. The panel and the sources
   page are the same markup twice (`sidepanel/panel.html`, `runner/export.html`).
2. **A heading style that is quieter than the text.** `.be-section-title` (`panel.css` l.130) is
   11 px, 700, uppercase, `--muted`, used as `h2`, `h3` and `h4` alike, so the levels look the
   same and all look like labels. Sub-blocks use `.be-subsection` with a top border only. There
   is no spacing scale: margins are set per rule (4, 6, 8, 10, 12 px).
3. **Every button is either primary or a link.** `.be-action-btn` comes as `primary`,
   `secondary` (grey, full width) or `.be-link` (11-13 px purple text). There is no quiet
   button, no destructive style and no overflow menu, so components make whatever they add
   primary or full width, and secondary actions become links.
4. **Explanations live in the strings, not behind them.** Notes are in `_locales/<lang>/
   messages.json` as whole paragraphs and rendered as `.be-note` (12 px grey, always visible):
   `publish.html` alone uses `.be-note` 39 times. Empty states explain why they are empty
   instead of being hidden. Each long text is in six languages, so it costs six times to keep.
5. **The shared Il Conto pages set the source row and the progress.** The row's lines ("Code
   adapter", "Where it runs", "For Canada", "Not run yet") and the result lines come from Il
   Conto's `@ilconto/source-pages` (`vendor/ilconto/source-pages.js`, rendered by
   `runner/source-pages-ui.js`). They were written for Il Conto's Sources page, where a source
   can be a file, a recipe or an extension adapter; in the extension all are code adapters
   that run in the extension, so three of the six lines say nothing. Changing them means an Il
   Conto change and a new pin.
6. **The network view shows its raw data.** `runner/activity-ui.js` draws each run's requests,
   log and three groups in full, and the popup reuses it unchanged; there is no summary level.
7. **One global notice.** The background keeps a single `ilconto.notice` (`runner/pause-ui.js`
   l.33), shown in the site block whatever the site.
8. **No shared field styles.** `export.css` styles four fields by id; every other input,
   select and textarea is the browser's own, so each full page looks different.
9. **Colours chosen apart from Il Conto.** `panel.css`'s palette predates Il Conto's design
   tokens (`ilconto/web/src/design-system/tokens.css`) and was never aligned.

## Per surface

Severity: **major** (costs time, errors or trust), **minor**. Fixes marked (AS) belong to the
Add sources rework and are not in the fix plan.

### Side panel (Chromium 360x860, Firefox sidebar the same layout)

| Problem | Severity | Screenshot | Fix |
|---|---|---|---|
| One long column of nine blocks; 3,011 px fresh, over 6,000 px after a run | major | `harness/chromium/panel-fresh-light.png`, `panel-updated-light.png` | Split the panel into three views behind a tab bar under the header: **This site** (pause, export it, its domains folded), **Sources** (the list, Update all and its progress), **Network** (folded per run). Open on Sources when the tab's site has no adapter. |
| Your Il Conto is the fourth block, at the edge of the first screen (address field 600 to 930 px down) | minor | `harness/chromium/panel-fresh-light.png` | A connection chip in the header ("Not connected" / "Connected to ..."), and on first run a setup card at the top: 1 Connect, 2 Add sources, 3 Update all, each ticked when done |
| Four primary buttons at once; Export now primary when unconnected and not a source | major | `harness/chromium/panel-fresh-light.png` | One primary per view: Update all on Sources, Export now on This site only once it can do something; others secondary |
| Pause takes two full-width buttons and a select at the top of every view | minor | `harness/chromium/panel-sources-light.png` | A one-line "Runs on Example Broker. Pause..." with a small menu (this site / everywhere, for how long); full controls only once paused |
| "The last run" notice shows another site's run | major | `harness/chromium/panel-stale-light.png` | Show it only when its adapter serves this tab's site; otherwise name the adapter ("Example Bank's last run blocked ...") in the popup and on Network |
| "This tab's domains": three boxes saying "None." | minor | `harness/chromium/panel-fresh-light.png` | One line ("1 allowed, 0 outside the list, 0 blocked"), groups shown only when not empty, folded |
| Several adapters on one site: blocks run into each other, each with its own primary | minor | `extra/firefox/x-panel-update-done-viewport-light.png` (test build) | One "Export this site" with a choice of adapter, or a gap and divider per adapter |
| Add sources: an always-open list of every adapter (27 real, 43 in the test build) pushes Update all down 1,500 px; stays open after adding | major | `harness/chromium/panel-fresh-light.png`, `panel-updated-light.png` | (AS) groups, search, filters, Yours; and close it after "Add" |
| Pairing says the same thing twice ("Waiting for you to approve ... with this code." then "On your Il Conto, approve the extension with this code:") | minor | `harness/chromium/panel-pairing-light.png` | One line above the code; Cancel as a button, not an 11 px link |
| After Update all ends the panel stays scrolled where it was (Firefox: mid-list) | minor | `extra/firefox/x-panel-update-done-viewport-light.png` | Progress pinned (below) makes this moot; else scroll to the result's summary |
| At 320 px it reflows without sideways scroll | ok | `harness/chromium/panel-fresh-320-light.png` | |

### Update all in progress, waiting for sign-in, failed, skipped, done

| Problem | Severity | Screenshot | Fix |
|---|---|---|---|
| Progress drawn under the sources and boxes, out of the first screen (about 2,700 px down on a real build's bank tab; 4,500 px in the test build) | major | `extra/chromium/x-panel-update-waiting-viewport-light.png`, `x-panel-update-waiting-sign-in-light.png` | A progress bar pinned under the header while a run goes: "Updating 2 of 3 · Example Bank waits for you to sign in · Go to its tab · Skip · Stop". It stays, collapsed to "Done: 2 complete, 1 skipped · See results", until dismissed |
| Source rows say "Not run yet" while they run; Run greyed out with no reason | major | `extra/chromium/x-panel-update-waiting-sign-in-light.png` | Each row shows its live state (waiting, running, done) from the same progress |
| Each result is a paragraph: counts, the import's numbers, the blocked-domain notice and actions in one block | major | `harness/chromium/panel-updated-light.png`, `extra/chromium/x-panel-update-done-skipped-failed-light.png` | One line per source (status + "15 rows, sent"), the rest under "Details"; the blocked-domain line once, on Network |
| "Skipped ... The page holds no session." | minor | `extra/chromium/x-panel-update-done-skipped-failed-light.png` | "Skipped: you weren't signed in to Example Bank. Sign in, then Run it." with Run |
| "14 waiting for their account to be mapped" says what Il Conto needs but not where | major | `harness/chromium/panel-updated-light.png` | Link it: "14 rows need an account in Il Conto: Map them" to Il Conto's page (the "who fixes it" rule) |
| Failed (Il Conto not answering, site changed): clear next steps, but long, two link-buttons plus "Save files" | minor | `harness/chromium/panel-ilconto-down-light.png`, `panel-site-changed-light.png` | Keep the words, shorten to the first sentence with "Why?" folded; the retry as a button |
| Update all is enabled with no sources, and primary | minor | `harness/chromium/export-fresh-light.png` | Disabled with "Add a source first", or hidden until there is one |
| Stop is a plain word under a greyed-out primary | minor | `extra/chromium/x-panel-update-waiting-sign-in-light.png` | Stop in the pinned bar, as a secondary button |
| Sign-in banner on the site | ok | `extra/chromium/x-site-sign-in-banner.png` | Keep; the panel's pinned bar should match its words |

### Your sources (rows; side panel and the sources page)

| Problem | Severity | Screenshot | Fix |
|---|---|---|---|
| Six lines per row, three of them the same for every source ("Code adapter", "Where it runs: the extension", "For Canada") | major | `harness/chromium/panel-sources-light.png` | In the extension: name, what it reads, last run in one line, start page on hover or in Details. Needs Il Conto's `source-pages` to let the host drop lines |
| Five actions in three rows; Remove and Export everything again look like Details | major | `extra/chromium/x-export-after-update-light.png` | Run as the row's button, the rest in a "..." menu (Details, Export everything again, Remove in red), Select only in a "Select" mode |
| The sources page and the panel keep separate To Il Conto / Save files choices | minor | `extra/chromium/x-export-after-update-light.png` | One stored choice, shared |
| The sources page is the panel stretched to a 720 px column | minor | `harness/chromium/export-fresh-light.png` | Use the width: the list left, Update all and its progress right, at 1280 px |

### Add sources (being reworked)

As it is today: a flat list of every adapter, with a page field under each ticked one and a
grey hint above (`harness/chromium/panel-fresh-light.png`, `extra/chromium/x-panel-add-sources-
connected-light.png`). Its checkboxes are the 44 "small targets" the audit counts in each panel
state (20 px, passing WCAG 2.5.8 by their spacing). In the test build 13 "Test:" adapters show
there: the rework's filters should keep test adapters out of a person's list. Nothing else here:
that branch owns it.

### Popup (340x600)

| Problem | Severity | Screenshot | Fix |
|---|---|---|---|
| After a run it is 2,231 px: the run's full request list and log under the tab's domains | major | `harness/chromium/popup-after-run-light.png` | The popup shows a summary only ("Last run 14:25 · complete · 1 blocked"), with "See in the panel" |
| "The last run" notice is another site's | major | `harness/chromium/popup-after-run-light.png` | As in the panel |
| Fresh, it doesn't say the extension isn't set up | minor | `harness-firefox/firefox/popup-fresh-light.png` | "Not connected to Il Conto yet: Open the panel to set up" as its first line |
| Firefox: still scrolls 12 px sideways once taller than its window (2026-11-29's #14) | minor | `harness-firefox/firefox/popup-after-run-light.png` | Fixed by making it shorter; else `width: auto` past 340 px |
| Unsupported page: short and clear | ok | `harness/chromium/popup-unsupported-light.png` | |
| An update waiting for approval: said with Review | ok | `harness/chromium/popup-update-waiting-light.png` | |

### Adapters page (the settings)

| Problem | Severity | Screenshot | Fix |
|---|---|---|---|
| It opens on setup for developers (User scripts in Chrome, Your Il Conto's AI) before the list | minor | `harness/chromium/adapters-light.png` | List first; User scripts shown only when a local adapter needs it; AI under a "Settings" section or its own page |
| Over 6,000 px: each adapter is 4 lines, a Details button and a fold | minor | `harness/chromium/adapters-light.png` | A table-like list (name, version, origin, needs trust) with Details per row; domains in Details |
| The AI checkbox is a 13 px box disabled with no visual cue, its note four lines | minor | `harness/chromium/adapters-light.png` | A switch with one line and "Connect to Il Conto first" as its state |
| Update approval reads as one paragraph of everything it may do | minor | `harness/chromium/adapters-update-approval-light.png` | "What changes" first as a short list (new domains), "Everything it may do" folded |

### Adapter Details page

| Problem | Severity | Screenshot | Fix |
|---|---|---|---|
| Eleven sections, each explaining itself even when empty (Third parties, Known blocked hosts, Known page writes: "It names none: ...") | major | `harness/chromium/details-broker-after-run-light.png` | Hide empty sections (say "none" once in What it does); one sentence each, the rest in "What's this?" |
| "On this page" is a cloud of 11 links | minor | `harness/chromium/details-broker-after-run-light.png` | Il Conto's SectionNav pattern (a side list at 1280, a select at 320), or fewer sections |
| What it does and its last run first: good (design B) | ok | | |

### Catalogue and community scripts

| Problem | Severity | Screenshot | Fix |
|---|---|---|---|
| "Add" is a small link; the approval appears in a separate card under the whole list, away from the entry pressed | major | `extra/chromium/x-catalogue-review-light.png` | Add as a button; the approval as a dialog (or in place under the entry) with "Approve and add" and Cancel |
| Each entry is 8 lines; "Not reviewed by Il Conto: from ... key C4208F..." repeats per entry and again in the approval | minor | `extra/chromium/x-catalogue-with-repo-light.png` | Once per repository as a badge; entry: name, what it reads, reaches, needs trust |
| Repository form: unstyled fields, "Minisign public key" | minor | `extra/chromium/x-catalogue-review-light.png` | Shared field styles; "Signing key (minisign)" with a one-line hint |
| One axe finding once a repository is added (both browsers) | minor | `extra/chromium/x-catalogue-with-repo-light.png` | Find and fix with the harness |

### Publish and Build (sharing, AI)

| Problem | Severity | Screenshot | Fix |
|---|---|---|---|
| Publish opens on two paragraphs; its four fields flow inline with their labels | major | `extra/chromium/x-publish-light.png` | Label above each field (shared field styles), one sentence intro, the rest in "How publishing works" |
| Build: an empty section title, the label beside a small textarea, a page that says "this site" when opened without one | minor | `extra/chromium/x-build-light.png` | Title "Build an adapter for <site>", label above a full-width field, "Open a site first" when none |

### Not set up, errors and the empty first run

| State | Severity | Screenshot | Comment and fix |
|---|---|---|---|
| Empty first run (panel) | major | `harness/chromium/panel-fresh-light.png` | No "start here": see the setup card above |
| Not connected (To Il Conto off) | ok | `harness/chromium/panel-fresh-light.png` | Says where to connect |
| Il Conto not answering | ok | `harness/chromium/panel-ilconto-down-light.png` | Says what to check and what to press; shorten |
| Site changed | ok | `harness/chromium/panel-site-changed-light.png` | Says who fixes it, with Details |
| Stale build | ok | `harness/chromium/panel-stale-light.png` | Top, with its button |
| Signed out (single run) | minor | `harness/chromium/panel-signed-out-light.png` | "The page holds no session": plain words |

### Keyboard and screen reader

No axe findings in Chromium; Firefox's are the theme switching under the audit (as on
2026-11-29). Focus shows everywhere. Two structural notes: all heading levels look the same (a
screen reader hears h2/h3/h4, a sighted person sees one style), and a pinned progress bar should
be one `role="status"` region, so a run's progress is announced once rather than per row.

Firefox's two baseline findings, explained and fixed (2026-12-12, `fix/firefox-a11y`; held by
`tests/browser/usability.e2e.mjs` in both browsers):

- The pairing's "Open the approval page" at 1.28:1 (1.01:1 dark): `.be-action-btn` eased its
  ground (`transition: background .15s`) on every change, a theme change too, while its words
  changed at once; Firefox runs no transition in a tab out of sight (the panel is behind the
  approval page Connect opens), so the button kept the old theme's ground. The ground now
  eases only into a hover; its tokens (`--surface-2` and `--text`, ADR-1354's `--secondary`)
  were right all along.
- Focus unseen on the Sources view (25 of 29): the audit's Tab walk, not the panel. After a
  click, `blur()` left the next Tab part way down, the walk went past the page's end into
  Firefox's own controls and on, and Firefox under WebDriver BiDi moves the focus back into
  the page without focusing it (no focus event, no `:focus-visible`). The walk now starts at
  the page's top and ends where the focus leaves the page. Firefox: 0 of 228 unseen.

## Fix plan, in branches

One branch at a time (the cross-cutting style first, as the others build on it). Sizes are
rough: S under a day, M one to two days, L three or more, each with its unit and browser tests
and every string in the six languages.

| Order | Branch | What | Size | Problems |
|---|---|---|---|---|
| 1 | `fix/ext-section-style` | One section style: headings 15 px dark for sections, 13 px semibold for sub-blocks, a real gap between blocks and items, no cards in cards; a spacing scale; shared field styles (inputs, select, textarea, labels above); a quiet button, a destructive style, a "..." menu component; the accent aligned to Il Conto's teal tokens | M | 3, 7 (styles), 10 |
| 2 | `fix/ext-pinned-progress` | Update all's progress pinned under the header while it runs and after (n of N, the waiting source with Go to its tab / Skip, Stop); rows show their live state; one line per result with Details folded; scroll kept | M | 2 |
| 3 | `fix/ext-panel-views` | The panel in three views (This site, Sources, Network), the connection as a header chip, a first-run setup card, one primary per view, the pause folded to one line | L | 1, 4 |
| 4 | Il Conto `fix/source-pages-compact` then `chore/pin` here | `@ilconto/source-pages`: let the host hide the kind, runs-in and countries lines; the row's actions as Run plus a menu; short result lines with the rest behind Details; "rows need an account: Map them" linked to Il Conto | M (Il Conto) + S (pin) | 6, 7 |
| 5 | `fix/ext-network-summary` | Network and this tab's domains as summaries (counts, groups only when not empty), request lists and logs folded; the popup shows the summary and "See in the panel" | S to M | 8 |
| 6 | `fix/ext-notice-per-site` | The last run's notice kept per adapter and shown only on its site (else named) | S | 9 |
| 7 | `fix/ext-words` | A wording pass: every note to one visible sentence with "What's this?" for the rest; the jargon list above replaced; empty sections hidden rather than explained (Details); in en, fr, it, de, es, pt | L | 5, 6 |
| 8 | `fix/ext-pages-layout` | Full pages: the sources page in two columns at 1280; adapters page list first, setup moved; Details' section nav; catalogue approval as a dialog with Add as a button; Publish and Build forms on the shared field styles; the shared To Il Conto / Save files choice | M to L | 10, per-surface |
| 9 | `test/ext-usability-harness` | The harness's T6, T11 and T9a selectors, the extra states of this review (Update all running, waiting, skipped, done; catalogue; Publish; Build), test adapters off the person's site | S | the evidence |

Not in the plan: Add sources' grouping, search, filters and "Yours" (on `feat/add-sources-groups`).
Branch 3 should land after that one, since it moves Add sources into the Sources view.
