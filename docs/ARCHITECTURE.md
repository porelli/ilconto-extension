# Architecture: the file map

What each part of the Il Conto extension does. Every site it supports is an Il Conto adapter
(code adapters and recipes, the equity-adapters plan's X streams, in the Il Conto repository:
`docs/superpowers/plans/2026-11-23-equity-adapters.md`, design
`docs/superpowers/specs/2026-11-23-bank-adapters-design.md`) run by the runner below; the
content scripts the extension had before are gone (ADR-1041). Written for X-1 (2026-11-23),
brought up to date for E-4 (2026-11-28).

## The adapter runner (ADR-1002)

Il Conto's adapters (code adapters and recipes, the X streams' format) run in a tab of the runner's own (a copy of the person's tab, closed when the run ends; the person's own tab, never closed, for an adapter whose folder says `run_in: own_tab` in `extension.json`, ADR-1002 decision 32; its capture listening before its banner shows, which counts down once a header is late, and Export all's sign-in wait kept in that tab, decision 39),
under a network guard that holds the whole run:

```
popup / adapters page --adapter-run--> background (runner/background.js, runner/runs.js)
                                          |  guard: DNR session rules for the run's tab and what the
                                          |  institution's pages start elsewhere (+ Firefox webRequest);
                                          |  WebRTC and preconnects off (privacy)
                                          |  capture: webRequest headers to named hosts
          realm page (runner/realm.html)  <--port, JSON text-->  background  --tabs.sendMessage-->  agent (runner/agent.js)
          runtime + adapter, in its scope                                                      |  page-world bridge
          (offscreen doc / background frame)                                                   v  (runner/page-world.js)
                                                                                         the bank's page
```

A local (community) adapter's code runs instead as a user script in the tab
(`runner/user-world.js`), its `ctx` still in the realm.

The side panel (in its window, or in a tab with ⇪) and Settings (`runner/settings.html`) share one
engine, `runner/export-page.js` (ADR-1005, ADR-1041): the panel runs "Export all" over the person's sources,
one run after the other through the runner above, and sends what each read to the person's Il
Conto (device grant, then the import API with the adapter's provenance) or saves it as files:

```
side panel  --export-all--> background (runner/export-all.js) --start--> runner (each source)
     |                              |  report: outputs, files, outcome
     |  Save files (downloads)      v
     +<-- export-files, export-file-part (one part a message) ---- the shared formats (vendor/ilconto/source-pages.js)
                                    |
                        runner/ilconto.js --https, bearer, no cookie--> the person's Il Conto
```

The catalogue (its repositories in Settings › Catalogue, its entries on the developer page
`runner/catalogue.html`, stream X-6, Il Conto's ADR-0996) reads the person's
signed repositories in the background (`runner/catalogue.js`): `index.json` verified with the
repository's minisign key (`runner/minisign.js`), each `adapters` and `site-recipes` pack held
to the index's size and SHA-256, one kind of entry. A code adapter added from it is kept with
the local adapters, with the review state the signed index gave it, and runs as a user script;
a recipe is kept as data and runs by its id on Il Conto's recipe engine. An update that widens
what an entry may do waits for the person's approval; one asking for nothing new replaces the
approved version when the repository is refreshed (a version nobody reviewed is said so).
Each file is read as it arrives, refused past its limit and given up after 30 seconds.
"Copy as a new adapter" saves a zip of the copy's files with `<id>.ilconto-adapter`, the package
an instance admin uploads as is. Removing a repository gives its host's browser permission back
unless another repository or an adapter still reaches it.

The sources list, a run's progress and a run's network report are Il Conto's shared source
pages (`@ilconto/source-pages`, its ADR-1038, pinned as `vendor/ilconto/source-pages.js`):
their view models and wording in Il Conto's six languages, drawn with the DOM by
`runner/source-pages-ui.js`, every line marked `data-line`, held to the package's conformance
fixtures in Node and in both browsers (ADR-1041).

The toolbar popup (`runner/popup.html`, the redesign's step 3) is about the tab it opens over
only: over a supported site, its source by name (the panel's lead site script), its last run,
what that run blocked (folded) and "Export <name>", or for a site not yet a source "Add and
export" with a quiet "Just this once"; on a page it doesn't run on, how many sources there are
and how many need the person, with "Open the panel"; not connected, "Set up" (the panel). No
Export all: the panel's home has it. It pauses the extension on a site or everywhere
(`runner/pause.js`): no run starts on a paused site, no
guard rule or header capture applies there, and the watcher (`runner/watch.js`) doesn't go in. The pause's controls (`runner/pause-ui.js`: the tab's site and its pause, Pause on
the site or everywhere for how long, Resume) are one component, folded under "Pause..." in the
popup and on the screen of the tab's site in the side panel (which follows its window's active tab); each copy shows
a change made from the other at once, from the pause's and the notice's storage changes. An
export started in any view (the popup, a panel of any window or in a tab) is followed by
every other one open: the background writes `ilconto.export` (`{ started_at, running }`) to the
session's storage as it starts and ends, and a view not following an export follows it from then on.
A page saves an export's files by itself only when it started that export or opened while it
ran; one started in another view is followed, its files left to its "Save files", and its end
doesn't ask Il Conto again for an open "Add sources". The background refreshes the access token
once for every call that needs it at the same time (a refresh token works once: two refreshes
at once would sign the person out).

Building and repairing adapters with the household's AI (ADR-1180 to ADR-1185, off until
the person turns it on, `runner/ai.js`) goes through the person's Il Conto only, its
`/api/v1/adapter-builds` endpoint with the `adapters:build` scope (Il Conto's ADR-1135):

```
side panel "build one" / "Repair" --> runner/build.html (runner/build.js drives the steps)
     |  build-read: the tab's page as loaded (runner/build-reader.js) and its requests (runner/seen.js)
     |  masked with Il Conto's pinned shape (vendor/ilconto/recipe-adapter.js), checkShape, shown in full
     v
background (runner/builds.js) --runner/ilconto.js--> Il Conto's endpoint --> the household's model
     |  look: one GET in the tab, paced 5 s; stops at 429/503, a robot check, a sign-in page
     |  draft: runner/draft.js's checks, then a check run (runner/runs.js, `check`: read-only, 28 days)
     |         and its synthetic site (`synthetic`: its pages answer, nothing leaves), checkFixture
     v
approval --> runner/community.js (origin ai; a repair as local.<site>, or a waiting update)
```

## Files

| Path | What it does |
|---|---|
| `manifests/firefox.json` | Firefox, Manifest V2: host permissions, `sidebar_action`, the toolbar popup, background scripts (pdf.js first), web-accessible page scripts. |
| `manifests/chrome.json` | Chrome, Manifest V3: the same with `host_permissions`, `side_panel`, a service worker. The root has no manifest, so a browser can't load the unbuilt folder. |
| `scripts/build.sh` | Copies the sources and one manifest into `dist/firefox` and `dist/chrome` (or `$OUT/...`), then wraps the bundled adapters (`scripts/build-adapters.mjs`) and stamps the builds (`scripts/build-info.mjs`). No bundler, no transpiling. |
| `scripts/build-info.mjs`, `runner/build-info.js` | Each build's stamp (ADR-1002, decision 16): the package's version, the git commit ("-dirty" with tracked changes) and the date in `build-info.json`, and as Chrome's `version_name`; the "Build <version> · <commit> · <date>" line at the bottom of the popup, the side panel and the Details page. |
| `background/background.js` | The background's entry: Chrome's service worker loads pdf.js (for `ctx.pdf.read`), Il Conto's runtime, recipe adapter and shared source pages, then the runner's scripts (Firefox's manifest lists them). Nothing else (ADR-1041). |
| `sidepanel/panel.html`, `panel.css`, `panel.js` | The side panel by source (the redesign of 2026-12-19, `docs/superpowers/specs/2026-12-19-extension-ux-redesign.md`, step 2): over the engine it shares with Settings (`runner/export-page.js`), its home and each source's screen (`runner/panel-sources.js`), following one tab (the pause, the tab's domains and its site's screen together), and the one before it when it closes; its short name with the connection beside it; the theme. |
| `runner/panel-sources.js` | The panel's home and a source's screen: one line per source (its state as an icon and words, "Running · 1:20", "Waiting for you to sign in", "Up next", its last run), each opening its screen; on it, one source only: Now (the live line in its one status region, Go to its tab, Skip this one, Stop; else Export <name>, Sign in, or for a supported site not yet a source "Add and export" and a quiet "Just this once"; AI's build, repair and fixes on the tab's site), "n of m" in Export all, its last run (the shared line with what the extension adds, then what was blocked: "Blocked as usual: N hosts" folded and muted, or a warning for a host its site script doesn't expect and no earlier run blocked, `activity.blockedSplit`), its history ("This tab now", the last run's network, its earlier runs kept by `activity.keep`, Details of the site script) and Manage (Export everything again, Remove). It follows the tab's source, during an export the source waiting for the person, else the one running, until the person chooses a screen. |
| `sidepanel/theme.js` | Light/dark theme applied before first paint. |
| `icons/` | `icon.svg` (Il Conto's icon, `web/public/favicon.svg`, with an extension mark) and its 16, 48 and 128 px PNGs. |
| `lib/pdf.min.js`, `lib/pdf.worker.min.js` | pdf.js 3.11.174 (Mozilla, Apache-2.0, notice kept in the files and `lib/LICENSE-pdf.js.txt`). |
| `tests/*.test.mjs` | `node:test` suites: the runner's, its scripts', each bundled adapter's, the identity and the builds. Synthetic fixtures only. |
| `runner/background.js`, `runner/runs.js` | The runner's side of the background: one run at a time in its own tab, its guard, settings, capture, agent, realm and teardown, its notice; a run whose tab the site sent to a host the manifest doesn't declare (or the guard kept it from one) ends signed out, saying where; a page an adapter declaring `navigate` opens (`ctx.page.navigate`, Il Conto's ADR-1228): the run's own tab navigates to it, as a person opens it, the main document's status and headers from webRequest, then the agent goes in again and answers its markup (the documents it left keep their hosts for the notice; a local adapter's code, in the tab, can't); for a run to Il Conto alone of an adapter declaring `known` (Il Conto's ADR-1283, ADR-1329), what Il Conto already has of its stores, asked once before the guard goes on and answered to `ctx.known` for the declared kinds only; `adapter-run`, the adapters page's and the popup's messages; the badge. |
| `runner/pdf.js` | PDF statements as text, by code (pdf.js, never a model; ADR-1002, decision 23): a run's `pdf` operation for `ctx.pdf.read` (an adapter declaring `pdf`; only the run's own files; text lines or positioned cells per page, from the page's top; 200 pages, 32 MiB, 20 s; a PDF that doesn't read, or has no text, fails the adapter's account, never the run). |
| `runner/guard.js`, `runner/capture.js` | The network guard (DNR session rules for the run's tab and the institution's workers and popups, a write's `{name}` placeholder as one path segment; the page's own files, GETs of scripts, style sheets, images and fonts from under the institutions' registrable domains by the Public Suffix List, and its reads and `other`s there, let through by rule, ADR-1002 decisions 29 and 31; the manifest's third parties' scripts, and their reads where they may, from their hosts as written, decision 31, and the checks of those hosts (never a public suffix); Firefox's webRequest body and header checks, a write narrowed to named calls held to them; what it blocked, for the notice) and header capture for `capture_header`, kept per path where it names paths (ADR-1009), and whether a path holds a captured value (`holds`, for the network report, ADR-1037). |
| `runner/privacy.js` | WebRTC and the browser's preconnects off during a run, given back after. |
| `runner/activity.js`, `runner/activity-ui.js` | A run's domains (ADR-1002, decision 14): contacted, not contacted and blocked (what the runtime refused too), and refused by the person's network (decision 31, amended 2026-11-29), counted by host (read or write, counts, first and last time only), what each domain is (a known blocked host its note, decision 18), and the adapter's own requests by method, host and path with status and size, checked again, never a query (ADR-1037), and the run's log (the adapter's lines as the runtime let them through, names and counts, with "Copy log"), kept per adapter's last run with how it ended and shown live, each run a card (three coloured counts, the requests apart, the log, three boxes, "What's this?"; its groups and requests the shared network report's lines, ADR-1041, with the times, badges and certificates the extension adds), on the adapters page and the adapter's Details page; the network of a source's last run on its screen in the side panel (decision 17), with "Who owns it?"; the record as Il Conto's network report for the export (`report`); and each tab's domains while the person browses a supported site (ADR-1021): allowed, outside the list (not blocked), blocked where the guard holds the tab's requests during a run (its own scope), each host from one source, kept per tab in the session, live in the side panel ("This tab now"). |
| `runner/sign-in-banner.js` | The strip the background puts at the top of a sign-in tab of Update all's (ADR-1351): its words, "Skip this one" and "Stop" (and "Run again" first on a step-up's wait, amendment of 2026-12-24), in a closed shadow root; it reads nothing of the page, and tells the background only which button a real click pressed. |
| `runner/watch.js` | The watcher the background puts into a supported site's page while the person browses it (ADR-1021): the hosts of the page's navigation and resource timing, with times and counts, told to the background; nothing else. |
| `runner/rdap.js` | Who registered a domain (ADR-1002, decision 17): asked only on the person's click, from the background, over RDAP at the registry IANA's bootstrap names; its own allowlist, GET without cookies, 10 s, 64 KiB, answers kept a day. |
| `runner/pause.js`, `runner/pause-ui.js`, `runner/popup.html`, `popup.js`, `popup.css` | The kill switch: the person's pauses, the pause's controls (the popup's and the side panel's, folded under "Pause..."), the toolbar popup on its tab (its three states, the source's one main action, its live line and "Reading in your tab" while it runs, "Go to its tab", the badge's "!" seen once it shows the site's last run; its own size, as a popup has none). |
| `runner/live-line.js` | A running source's live line, one wording for the panel's home and screen and the popup: what it reads now and since when, the rows read so far and for how long, "needs you" or a minute without news, "Reading in your tab" for a run in the person's own tab (ADR-1002 decisions 32 to 38), and `EXPORT_KEY`, where the background says an export started or ended. |
| `runner/realm.html`, `realm.js`, `scope.js`, `host.js` | The realm a bundled adapter or a recipe runs in: Il Conto's runtime, the adapter's wrapped file called with its scope, the runtime's `Host` over messages (its `known` too, ADR-1329), and `ctx.extension` beside Il Conto's ctx (ADR-1002 decision 41: `wait`, a pause on the realm's timer; `kept` and `keep`, what the adapter keeps for its source, held by the background with the run's report); a local adapter's `ctx` (its `ctx.known` relayed, Maps as entries); an output refused for holding a token the page answered named by its field's path, never its value. |
| `runner/agent.js`, `runner/page-world.js` | In the tab, per run (again on each page the run opens there): requests with the page's session, downloads, storage reads, a declared cookie's value as the page's script reads it (`read_cookie`, Il Conto's ADR-1246), the loaded page's markup, page code through the main-world bridge (a bundled adapter's functions first). |
| `runner/user-world.js`, `runner/user-script-api.js` | A local adapter's code as a user script (Chrome's userScripts world, Firefox's user script and its API script); its ctx's every call relayed to the realm, `ctx.known` answering a `Map` by id. |
| `runner/export-all.js` | The person's sources and "Export all" (ADR-1005); what "Add sources" offers and why each is ticked (an account with it in Il Conto, with its first export from the day after the last Il Conto has: Il Conto's ADR-1352), and the open sites "On this site" adds at once (ADR-1350): each source run in turn through the runner (from a week before its last export, or for Il Conto earlier when Il Conto lacks what its exports delivered: a week before the last day of its accounts or its newest order there, ADR-1005 decisions 13 and 15; account by account, `deliveredBy` against each account's `last_day`, when Il Conto lists them, amendment of 2026-12-24), what its adapter kept (`kept`, ADR-1002 decision 41) given to its next run for Il Conto and kept once Il Conto took a complete run (or a partial one whose adapter kept `resumes`, the part it reads again: `delivers`, ADR-1005 decision 16), its end said in the shared pages' reasons (ADR-1041 decision 9: a send that failed is `failed`, `import_failed`), its data sent to Il Conto after its run with its network report (a run to Il Conto alone of a source that reached it before told what Il Conto already has, ADR-1329; ADR-1037; what Il Conto did with its rows counted, ADR-1052), its files kept, its log in its result (`export-state`); a source signed out during Update all waits for the person (ADR-1351): its sign-in page (the manifest's `sign_in_url`, else the source's page) in a tab brought to the front with its banner, tried again from that tab (a copy behind it, as runs copy a tab) each time the tab loads a page of its hosts, skipped (Skip this one, Stop, its tab closed) or done, the others running meanwhile, those likely to ask first; "Sign in" for a signed-out site after an export; "Export everything again" forgets a source's last exports (ADR-1052); each change to the sources list made one after the other. |
| `runner/ilconto.js` | The person's Il Conto: its address, the device grant with `ilconto-extension` (`import:write`, and `adapters:build` with AI on), the build endpoint's calls and outcomes, naming this installation (its kept id, "<browser> on <OS>"), tokens refreshed and revoked, the import API's review batches, grants and receipts (with the adapter's provenance), a source run's network report (`PUT`), what Il Conto already has of an adapter's stores (`GET /api/v1/import/known`, ADR-1329), and which institutions the person has accounts with and the last day of each (`GET /api/v1/import/institutions`, Il Conto's ADR-1352). |
| `runner/add-sources-ui.js` | "Add sources"'s checklist (ADR-1350): the adapters grouped by country, then by type (the catalogue's, else told from the outputs), each group folding with its count and "Tick all"; the search and the country and type filters, which keep every tick; "Yours" first (the adapters that brought the person's data, kept by Il Conto, its ADR-1353), each with "Stop suggesting this", and "Stopped suggesting (n)" last; the ticked ones, in the order listed, for "Add N sources". |
| `runner/export-page.js` | The engine the side panel and Settings share (ADR-1005, ADR-1041), each page drawing the parts it has: connect to Il Conto; "Add sources", every adapter not yet a source in one checklist, those the person uses ticked with why, each with its start page, the first day under "Change the start" (ADR-1350); the sources in the shared rows, each with the extension's own (its page, its last exports, "Export everything again", confirmed first, "Remove", "Select" for "Remove N sources" with one Undo); where Export all sends ("To Il Conto" and "Save files", kept in `ilconto.outputs`, files while not connected, To Il Conto alone once connected unless chosen otherwise, ADR-1005 decision 14), followed by every page open; Export all and a source's own export, with Stop, and how many sources may ask to sign in (ADR-1351); a connection or source changed on another page shown at once. One status region per page. |
| `runner/settings.html`, `settings-page.js`, `settings.css` | Settings, one page in a tab (the redesign of 2026-12-19, step 5): Your Il Conto, Sources (with Add sources), Updating (where exports send), Pause (what is paused with Resume, Pause everywhere for how long), Catalogue (updates waiting, the repositories), Look (the theme, the language said) and For developers (the developer pages, the build id); `#ilconto`, `#sources`, `#add`, `#updating`, ... open it at its part, its heading focused (the panel's chip, ⚙, "Add sources", "Change", a screen's link, the popup's "Set up"). One status region, `#be-status`. |
| `.be-dev-nav` in `adapters.html`, `catalogue.html`, `publish.html`, `adapter-details.html`, `build.html` | The developer pages, grouped (step 5): each has the same four links (Settings › For developers, the site scripts, the catalogue's entries, publishing), and the build id in its footer (`#be-build`); each but the build page has one status region (`#be-status`). |
| `runner/source-pages-ui.js` | Il Conto's shared source pages drawn with the DOM (ADR-1041): a source's row, a run's progress, a network report's group, each model's line one element marked `data-line` and its language (`lang`); the conformance fixtures' cases drawn (`drawCase`, `linesOf`). |
| `runner/community.js`, `runner/adapters.html`, `adapters.js`, `adapters.css` | Local adapters in `storage.local`, added once the person approved their domains, third parties and `known` (again when an update adds one, ADR-1329); the adapters page and the user-scripts guide; adapters built with the AI (origin `ai`, a recipe kept as its entry, its synthetic site kept), a repair of a bundled or catalogue adapter as `local.<site>` naming it, a repair of the person's own as a waiting update with its diff (ADR-1181); the page's AI switch, connecting again for `adapters:build`, and a waiting repair's approval (`?update=<id>`). |
| `runner/ai.js` | The AI switch (off until turned on, only once connected) and the site-check etiquette's numbers: requests paced 5 s, check runs 28 days back, three builds a day per site (ADR-1180 decision 1, ADR-1185). |
| `runner/builds.js` | The background's build actions: the site's tab, its reads and one look, the endpoint, a draft's checks, its check run and synthetic run, approval, a repair's fix check and the person's choice (ADR-1180, ADR-1181). |
| `runner/build.html`, `build.js`, `build-page.js` | The build page beside the site's tab: what the person wants, each step masked with Il Conto's pinned `shape` and checked before it is shown and sent, the model's looks and drafts, failures back as masked notes, the approval with the model's reasons; closing it drops the draft. |
| `runner/draft.js` | A model's draft, parsed, never trusted: the manifest checks against the session, the reasons list for code adapters, the repair ids, its synthetic site, a check run's results, what stops a build, a waiting repair's diff. |
| `runner/seen.js`, `runner/build-reader.js` | A build's tab: its requests while the build page is open (method, URL, header names, never a value), and its page as loaded and a look as the page sends it. |
| `runner/adapter-details.html`, `adapter-details.js` | One adapter's Details page (ADR-1002, decision 15): who made it and where it came from with the SHA-256s of its installed files, the domains it may reach and why, its known blocked hosts with their notes (decision 18), its writes, its capabilities in plain sentences, what it produces, its code read-only, its last run's domains and notice; when it is an export source, its last exports and "Export everything again" (ADR-1052). |
| `adapters/<name>/` | Bundled adapters (ADR-1003): `adapter.json`, `adapter.js`, and their tests' `harness.json`, `expected.json` and synthetic `pages/`. Ported so far: Tangerine, TD EasyWeb, TD WebBroker, BMO (X-3a); ubank, ING, CommBank, Vanguard, AustralianSuper, Canada Life (X-3b); Wealthsimple (X-3c); Costco, Loblaw, AliExpress (X-4, ADR-1004); and BIL, Euro Risparmio, Selfwealth, Bitstamp since. |
| `tests/helpers/bundled.mjs`, `tests/helpers/harness-<stream>.mjs`, `tests/helpers/pages.mjs` | Which stream ported each bundled adapter; a bundled adapter's run in Node on its pages (Il Conto's harness in JavaScript), one per stream (ADR-1003, "One layout, a harness per stream"); what a site's own scripts give page code. |
| `tests/adapters-<stream>.test.mjs`, `tests/adapter-<name>.test.mjs` | Every bundled adapter's manifest, read-only rules, harness run and pages; each adapter's own cases (the coverage gate: 100% of every `adapter.js`). |
| `adapters/costco/`, `adapters/loblaw/` | Costco and the Loblaw banners' receipts as `ilconto.receipts` v1 (ADR-1004): Costco's orders GraphQL with the page's stored token and its declared refresh; PC Express with the headers the page sends its API. |
| `adapters/aliexpress/` | AliExpress's orders as `ilconto.receipts` v1 (ADR-1004): asked of the My Orders page's own app client (`lib.mtop`, `page_script`) as the page asks, once the page's app defined it (waited for as long as a page load may take: the run's tab is a fresh load, and the app may define it after the load), its scripts' two hosts declared as third parties. |
| `runner/catalogue.js`, `runner/minisign.js`, `runner/catalogue.html`, `catalogue-page.js` | The catalogue: the person's signed repositories, their entries (code adapters and recipes), adding once approved, updates that ask for more waiting for approval, "Copy as a new adapter"; someone's repositories (every one but Il Conto's own, by its key, ADR-1182): "Not reviewed by Il Conto" with their name, address and key, every install and update approved, ids never clashing, a signed `key-change.json` followed, an index that no longer verifies leaving nothing used until added again; minisign's signatures (Ed25519 by Web Crypto, BLAKE2b for prehashed ones); its page. |
| `runner/github.js` | GitHub, optional (ADR-1182 decision 3): a fine-grained token checked against its one repository, the published files committed to its default branch through the Git data API, from the publishing page only; the raw files' address others add, its issues for "Works for me"; for Submit (ADR-1183), the token's account, a file of the extension's repository, a fork, a new branch and a pull request. |
| `runner/keys.js` | The person's own minisign key (ADR-1182): made by Web Crypto's Ed25519, kept as minisign's scrypt-encrypted secret key file under their passphrase, opened only with it, signing as minisign does; a GitHub token sealed under the same passphrase (AES-GCM). |
| `runner/submit.js`, `catalogue/submit.json` | "Submit to Il Conto" (ADR-1183): its target as configuration built in (the extension's repository, Il Conto's catalogue and its key, where saved submissions go, closed until the repository is public); a published code adapter as a bundled adapter's folder under `ilconto.<name>` with its `catalogue/adapters.json` entry and a description for the maintainers, after publishing's scans; saved as a zip, or, open and signed in to GitHub, a branch (on a fork unless the token may push) and a pull request; what was submitted kept in `ilconto.submissions`; Il Conto's own catalogue's key, which the background takes as official, and the switch to Il Conto's version once it arrives (`runner/community.js`'s `accepted`, the panel's "On this site"). |
| `runner/packs.js` | A signed repository's packs (`adapters`, `site-recipes`) and index, written the same by the release's catalogue and the person's published repository; the package hash's one definition (`packageList`, Il Conto's ADR-1353 and ADR-1357), which the catalogue checks and the background records of a run. |
| `runner/publishing.js`, `runner/publish.html`, `publish-page.js` | Publishing (ADR-1182): the prefix, name and key (`ilconto.publishing`), export, import and a new key with its signed key change; the person's adapters with a synthetic site packed under their prefix, unreviewed, scanned with Il Conto's pinned `checkFixture` against what their build saw and for tokens not marked SYNTHETIC, signed, and saved as a zip; the https address to give others; the Submit section (`runner/submit.js`). |
| `scripts/build-libs.mjs` | At build time: `vendor/libs/libs.js` (`IlContoLibs`), @noble/hashes' BLAKE2b, fflate's zip writer and nanotar's tar writer from the locked dev dependencies, with their licences. |
| `vendor/ilconto/` | Il Conto's runtime, recipe adapter, recipe runner and shared source pages (`source-pages.js`), built from one commit (`PIN.json`). |
| `scripts/build-adapters.mjs` | At build time: each bundled adapter and the recipe runner wrapped for the realm, page functions for the bridge, `runner/adapters/bundled.json`, each adapter with its `type` from `catalogue/adapters.json` ("Add sources"' groups, ADR-1350). |
| `scripts/pin-ilconto.mjs`, `scripts/check-pin.mjs` | Pins Il Conto's files (and `--check`, the sync check), with the runtime API's version (`PIN.json`'s `runtime`, `adapters/runtime`'s package version); holds the tree to `PIN.json`. |
| `scripts/build-catalogue.mjs`, `catalogue/adapters.json` | The extension's signed catalogue (ADR-1016): one `adapters` pack per bundled adapter (adapter.json's exact text, its code and the code's SHA-256, the package hash, the pinned runtime API's version, description and changes per version from `catalogue/adapters.json`, review, maintainers, synthetic fixtures), `index.json` and its minisign signature, held to Il Conto's pinned schemas and to `runner/catalogue.js`'s checks; `--new-key` makes a minisign key pair; the key comes from the file `ILCONTO_CATALOGUE_KEY_FILE` names (no password), and `--public-key`/`--check-key` hold it to `catalogue/minisign.pub` (the key Il Conto compiles in; a placeholder until the key is made, which every reader refuses). `scripts/check-release.mjs`, the release's same-bytes check (ADR-1358): every pack's code, manifest text, package hash and runtime are the store zips' bundled copies. `scripts/verify-catalogue.mjs`: the signed catalogue verified with the public key alone, as the extension and Il Conto read it (ADR-1358). |
| `scripts/submission.mjs`, `scripts/ai-review.mjs`, `docs/submission-review.md`, `.github/workflows/ai-review.yml` | A submitted adapter's checks (ADR-1183 decisions 4 and 5): CI's `submission` job on a pull request (what each new folder of `adapters/` adds against the others, every file through Il Conto's pinned `check_fixture` and the token rule, a synthetic site's finding failing), the submissions' own suites (`tests/adapters-submitted.test.mjs`, `tests/browser/bundled-submitted.e2e.mjs`, every folder no stream lists), and the AI review: only on a maintainer's `ai-review` label, on the project's self-hosted runner with a model on that runner (a loopback address, no key), the base branch's code reading the diff with the checklist and commenting flags; skipped with a note while the runner isn't set up. |
| `.github/workflows/release.yml` | On the newest tag only (an older one never rolls the catalogue back), and never while `catalogue/minisign.pub` is the placeholder: every CI check, both builds zipped with their SHA256SUMS on the GitHub release, the catalogue signed in the `release` environment (a required reviewer approves first) from a mode-600 key file held to `catalogue/minisign.pub` and deleted after, verified by `scripts/verify-catalogue.mjs` and `minisign -V -H`, and published on GitHub Pages, the release a draft until Pages serves it (ADR-1016, ADR-1358). |
| `tests/runner-*.test.mjs`, `tests/scripts-*.test.mjs` | The runner's and its scripts' unit tests (the coverage gate: 100% of their lines). |
| `tests/browser/` | Browser tests: Chromium (Playwright) and Firefox (WebDriver BiDi) with a test build, synthetic `*.example` sites over a local proxy; Il Conto's examples and recipe conformance cases, the bundled adapters on their synthetic pages (the proxy answering their own hosts locally) and the guard during their runs, the guard, local adapters, the pause, Export all (against a stand-in Il Conto on 127.0.0.1, `tests/browser/ilconto.mjs`, and Il Conto's release binary with `ILCONTO_BIN`), the catalogue (a local signed repository, and the release's as `scripts/build-catalogue.mjs` signs it), each page's build line and the repository's root refused for want of a manifest; `*.test` hosts the test build may not reach. |
| `tests/fixtures/catalogue/rsign/` | An empty synthetic index signed by the minisign crate Il Conto signs with: the extension reads Il Conto's signatures. |
| `tests/fixtures/catalogue/rsign-key/` | A test key pair made by `rsign generate -W` (scrypt over an empty password), which the catalogue's tests sign with: never a release's key. |
| `tests/fixtures/ilconto/` | Il Conto's synthetic pages, examples and conformance cases (the recipes' and the shared source pages'), and the catalogue's index and `adapters` pack schemas with its synthetic pack, pinned with the runtime. |
| `docs/adr/` | The extension's decisions (Il Conto's sequence). |
| `docs/superpowers/` | The designs and plans each adapter was built from (history). |

## Where the port cut

Done (ADR-1003, ADR-1004, ADR-1041): every site's content script became an adapter package (a
manifest of hosts and capabilities, its code against `ctx`), the per-bank header capture the
`capture-header` capability, the page scripts the `page-script` capability, and the read-only
guard holds every run. The content scripts, their page scripts, the background's captures and
relays, and the side panel's directory and CSV export are gone.
