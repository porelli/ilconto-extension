# ADR-1041: The extension's shared source pages; its legacy paths retired

- Status: Proposed
- Date: 2026-11-28
- Builds on ADR-1002 (the runner in the extension), ADR-1003 (the adapters ported), ADR-1005 (Export all, Export to Il Conto, Save files) and ADR-1037 (the network report); stream E-4 of Il Conto's `docs/superpowers/plans/2026-11-26-sources-purchases-figures-navigation.md`, the sources-and-purchases design's step 8 (the extension's half); Il Conto's ADR-1038 (one Sources page, the shared source pages, the three actions in Il Conto's browsers)
- Amends ADR-1002 (decisions 12 and 17: the content scripts beside the runner; the side panel's Network section under its log), ADR-1003 (its decisions 4 and 9 and its "Known limits": the content scripts stay until each adapter is checked on its live site) and ADR-1005 (the export page's own list and results; `runner/formats.js`)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for both repositories)

## Context

Il Conto's S-6 (ADR-1038) made its Sources one page and put the extension's three actions in
its own browsers. The experience is to be the same in both places (the user's answer of
2026-11-26: "The experience should be the same. The extension and adapters are designed to do
all the 3 things"), so the plan's call B1 put what both show in one framework-free package,
`adapters/source-pages` (`@ilconto/source-pages`): the view models of a source's row, a run's
progress (of one source or all, to Il Conto or to files) and a run's network report, their
wording in English and French, and the files "Save files" writes (the extension's
`runner/formats.js`, moved there with the same output). Each place renders the models its own
way; the conformance fixtures (`fixtures/conformance.json`) hold every renderer to the same
lines, in order.

The extension still had its first way of exporting beside the runner: a content script per
site (`content/*.js`, registered from `content/scripts.json` by `runner/injection.js` so a
paused site got none), page scripts, the background's per-bank header captures and its panel
relays, `parse-pdf` for their statements, and the side panel's bank directory with "Fetch
accounts", a timeframe and "Download CSV". Every site has been an adapter since X-3 and X-4
(ADR-1003, ADR-1004), and ADR-1003 kept the content scripts "until each is checked on its live
site". The user decided (the sources design, step 8, approved 2026-11-26) that they go now,
with no shim (the project is unpublished), and that the side panel becomes the sources list
with the three actions.

The pin: `adapters/source-pages` is on Il Conto's `sp/s-6`, not yet on its main. This stream
pins `sp/s-6` at `c92abe562` (it holds `sp/s-5` and `sp/s-3`, which E-3's pin had); the
close-out re-pins to Il Conto's main once S-6 is merged.

## Decision

1. **The shared pages are pinned with the runtime.** `scripts/pin-ilconto.mjs` bundles
   `adapters/source-pages/src/index.ts` with Il Conto's own esbuild as one classic script,
   `vendor/ilconto/source-pages.js` (global `IlContoSourcePages`, AGPL-3.0-or-later), held
   to `PIN.json` as the other built files are, and copies the package's fixtures
   (`adapters/source-pages/fixtures`: the conformance cases, and "Save files"' synthetic run
   and the files it gives) into `tests/fixtures/ilconto`. No copy of the models or the words
   lives in the extension.
2. **One DOM renderer, `runner/source-pages-ui.js`** (`IlContoSourcePagesUi`): a source's
   row (`rowNode`: its icon or, without one, its monogram in the model's colours (Il
   Conto's ADR-1282), name, badge, what it is, what it reads, where it
   runs, for which countries, its last run in its tone, then "Sign in", "Details" and "Run"
   as buttons), a run's progress (`progressNode`: its title, the count as a status, each
   source's line in its tone, how they ended) and a network report's group (`groupNode`:
   its title with its count, each line's title, what it is and detail, what past the caps,
   or that it has none). Each line a model gives is one element marked `data-line`, in the
   model's order; what a page adds of its own carries none. The language is the browser's
   when the shared pages speak it, else English; dates in the person's time zone. Each line
   says its language (`lang` on its element), so a screen reader reads a French line as
   French beside the extension's English (WCAG 3.1.2). The rest of the extension's pages stay
   in English.
3. **The conformance fixtures hold it** in Node (`tests/runner-source-pages-ui.test.mjs`)
   and in both browsers with their own `Intl` (`tests/browser/sources.e2e.mjs`), every case
   in both languages: the lines Il Conto's web app is held to.
4. **The sources page is one component, in the export page and the side panel**
   (`runner/export-page.js`): the person's sources in the shared rows ("Sign in" opens the
   manifest's `sign_in_url`, else the source's page, ADR-1037; "Details" the adapter's
   Details page; "Run" exports that source alone), each followed by what only the extension
   has (the page a run starts on, when it last reached each destination, "Export everything
   again" (ADR-1052), confirmed first, and "Remove"); "Update all" (ADR-1005's "Export all",
   named as Il Conto's Sources and the shared progress title name it) with its choices "To Il
   Conto" and "Save files", each with its hint, in the shared words (`outputsChoice`; both may
   be chosen: R4 of ADR-1038, one action); and the export's
   progress in the shared view (to Il Conto when it sends there, its files counted on each
   line when saved too; "Run <name>" when one source was asked for alone), each line
   followed by the extension's own words, only what the shared line doesn't say (decision
   9), what Il Conto did with its rows, a notice, "Sign in", "Export again", "Save files"). While an export is followed only a line
   that changed is drawn again, so a button the person is on keeps its focus. The exporter
   (`runner/export-all.js`) gives each source its row's input (`row`: kind, outputs,
   countries, places `extension`, sign-in page, last run, running now) and keeps each
   source's last run (when, how it ended, why).
5. **The side panel is that page**, with the pause and the tab's domains above it (ADR-1021)
   and its Network section at its foot: the export's runs while one goes on or was asked for
   from the panel, else the last run of the active tab's site's adapter, following the
   window's active tab (ADR-1002 decision 17, its place moved: there is no log any more).
6. **A run's card draws the shared network report** (`runner/activity-ui.js`, in the popup,
   the side panel, the export page, the adapters page and the Details page): its groups and
   the adapter's own requests are the report's `networkGroups` (ADR-1037's report, the one
   the export sends), in the shared words; the card keeps the user's layout of 2026-11-27
   (ADR-1037: a header, three coloured counts, the requests apart, three boxes with icons,
   "What's this?") and adds to each line what only the extension knows: when the domain was
   reached, its badges (a write, a write blocked, blocked as expected), Firefox's
   certificate, the known writes, what a domain none of the adapter's lists names is, and
   "Who owns it?". A tab's domains while browsing (ADR-1021) have no shared model and stay
   as they are.
7. **"Save files" and the import bodies use the shared formats**; `runner/formats.js` is
   deleted. The background loads `vendor/ilconto/source-pages.js`, and the unit tests hold
   its files to `files-expected.json` for `files-report.json`, byte for byte: the files Il
   Conto's browsers save.
8. **Retired, with no shim**: `content/*.js` and `content/scripts.json`;
   `runner/injection.js`; the side panel's bank directory, accounts, timeframe, "Fetch
   accounts" and "Download CSV", with `sidepanel/banks.js`, `timeframe.js` and
   `panel-storage.js` (the theme is kept in the extension's storage directly);
   `background/background.js`'s per-bank header captures, its panel relays and
   `parse-pdf` (it now only loads pdf.js and the runner); `runner/pdf.js`'s legacy layouts;
   the pause's `pausedRequest`; the manifests' page scripts (and pdf.js's worker, no longer
   reachable from a page); and their tests. The pause keeps holding everything else: no run
   starts on a paused site, the guard and header capture don't apply, and the watcher
   (ADR-1021) doesn't go in. ADR-1003's "kept until checked on the live site" notes are
   closed by this decision: an adapter not yet checked on its live site is still said so
   (its Known limits), and the person's live check is what confirms it.

9. **A run's end, said once, in the shared codes** (the review of 2026-11-28). The exporter
   gives each source's line and last run a reason in the shared pages' codes (their
   `REASONS`): an adapter's code they know as it is; the runner's codes mapped (a pause or an
   aborted page is `interrupted`, an adapter gone is `gone`, what the extension's setup
   stopped, a permission, user scripts, a tab, the network, is `unavailable`); none for a
   code they have no words for (an adapter asking for what its manifest doesn't declare, as
   Il Conto's web names them, `BY_ADAPTER_UPDATE`). Under the line the extension says only
   what it doesn't: the accounts a partial run didn't read, what to do ("allow user scripts on
   the adapters page first", "the adapter needs an update: ..."), an adapter's own code once;
   never the outcome or the counts again. A source whose data didn't reach Il Conto (refused,
   or a connection that stopped) ends `failed`, `import_failed`, as Il Conto's S-6 ends the
   same run, its files still saved, why under it ("Not sent to Il Conto: ..."); its last run
   too. While an export goes on, the source it runs says "Running now" in its row and no
   row's "Run" can be pressed (one export at a time), the rows following the export as its
   progress does, only a row that changed drawn again. Every change to the saved sources
   list (a run's end, files saved, a destination reached, a source added, exported again or
   removed) is read and written one after the other, so the page's "files saved" and the
   background's run end never drop each other's change.

## Alternatives considered

- **A copy of the models and words in the extension**: two wordings to keep in step; the
  conformance fixtures exist so there is one.
- **The extension's own progress and rows beside the shared ones**: the same run said twice
  in two ways.
- **Shared lines only, no extension words under them**: the extension knows what Il Conto
  did with the rows and what the person may do next; the shared model has no room for it,
  and leaving it out loses what the export page said.
- **Keeping the content scripts until each adapter is checked live**: the user's decision
  (step 8) retires them now; they were a second, unguarded way to every site.

## Consequences

- The extension's rows, progress and network groups change when Il Conto's shared pages
  change, through a re-pin; the conformance tests fail when the renderer and the fixtures
  part.
- A source's row reads "Where it runs: the extension" only: the extension doesn't know
  whether the person's Il Conto runs the same adapter.
- Recipes' rows are "Site recipe"; their files come from the same formats.
- Every site the extension supports is an adapter run under the guard; a site whose adapter
  fails on its live site has no older path to fall back on, and says so in its run.
