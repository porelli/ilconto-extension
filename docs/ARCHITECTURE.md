# Architecture: the file map

What each part of the Il Conto extension does today, before the port to Il Conto's adapter
package format (the equity-adapters plan's X streams, in the Il Conto repository:
`docs/superpowers/plans/2026-11-23-equity-adapters.md`, design
`docs/superpowers/specs/2026-11-23-bank-adapters-design.md`). Written for X-1 (2026-11-23).

## How it runs

```
side panel (sidepanel/)  --runtime message / port-->  background (background/background.js)
                                                          |  tabs.sendMessage / tabs.connect
                                                          v
                                  content scripts on the bank page (content/common.js + content/<bank>.js)
                                                          |  postMessage (same window only)
                                                          v
                                  page-context scripts (content/*-page.js, page-fetch-bridge.js)
```

1. The panel asks the active tab which bank it is on (`detect-bank`), then for its accounts
   (`fetch-accounts`), then streams transactions over a `fetch-transactions` port, all relayed
   by the background to the tab's content scripts.
2. `content/common.js` (loaded first on every supported page) holds the `BankExtract`
   namespace: the adapter registry (`registerBank`), `detectBank()` by host, the fetch
   strategies, date and range helpers, the record and CSV/JSON writers, the downloads, and
   the panel's message handlers.
3. Each `content/<bank>.js` registers one client (`BE.registerBank(id, {...})`) with
   `fetchAccounts`, `fetchTransactions` and optional hooks (`getHint`, `getAuth`,
   `detectCurrentAccount`, `csvFormat`). They read the site's own JSON APIs with the page's
   session; nothing is typed or clicked on the user's behalf.
4. The panel writes the result with the downloads in `common.js`: bank CSV, investment CSV
   (`INVESTMENT_CSV_HEADERS`, ADR-0857), grants CSV (`GRANTS_CSV_HEADERS`), or
   `ilconto.receipts` v1 JSON for stores.

## The adapter runner (ADR-1002)

Il Conto's adapters (code adapters and recipes, the X streams' format) run beside the clients
above, in a tab of the runner's own (a copy of the person's tab, closed when the run ends),
under a network guard that holds the whole run:

```
panel / adapters page --adapter-run--> background (runner/background.js, runner/runs.js)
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

The export page (`runner/export.html`, ADR-1005) runs "Export all" over the person's sources,
one run after the other through the runner above, and sends what each read to the person's Il
Conto (device grant, then the import API with the adapter's provenance) or saves it as files:

```
export page --export-all--> background (runner/export-all.js) --start--> runner (each source)
     |                              |  report: outputs, files, outcome
     |  Save files (downloads)      v
     +<-- export-files, export-file-part (one part a message) ---- runner/formats.js (CSVs, ilconto.receipts, review batches)
                                    |
                        runner/ilconto.js --https, bearer, no cookie--> the person's Il Conto
```

The catalogue (`runner/catalogue.html`, stream X-6, Il Conto's ADR-0996) reads the person's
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

The toolbar popup (`runner/popup.html`) opens the panel and the export page, and pauses the
extension on a site or everywhere (`runner/pause.js`): the content scripts above are registered by the background
(`runner/injection.js`, from `content/scripts.json`) so a paused site gets none, and no run
starts there. The pause's controls (`runner/pause-ui.js`: the tab's site and its pause, Pause on
the site or everywhere for how long, Resume, the last run's notice) are one component, in the
popup and at the top of the side panel (which follows its window's active tab); each copy shows
a change made from the other at once, from the pause's and the notice's storage changes.

## Files

| Path | What it does |
|---|---|
| `manifests/firefox.json` | Firefox, Manifest V2: host permissions, `sidebar_action`, the toolbar popup, background scripts (pdf.js first), web-accessible page scripts. |
| `manifests/chrome.json` | Chrome, Manifest V3: the same with `host_permissions`, `side_panel`, a service worker. The root has no manifest, so a browser can't load the unbuilt folder. |
| `content/scripts.json` | The content scripts per bank (each site's `common.js` first), registered by the background so a paused site gets none. |
| `scripts/build.sh` | Copies the sources and one manifest into `dist/firefox` and `dist/chrome` (or `$OUT/...`), then wraps the bundled adapters (`scripts/build-adapters.mjs`) and stamps the builds (`scripts/build-info.mjs`). No bundler, no transpiling. |
| `scripts/build-info.mjs`, `runner/build-info.js` | Each build's stamp (ADR-1002, decision 16): the package's version, the git commit ("-dirty" with tracked changes) and the date in `build-info.json`, and as Chrome's `version_name`; the "Build <version> · <commit> · <date>" line at the bottom of the popup, the side panel and the Details page. |
| `background/background.js` | Loads the runner (Chrome); relays panel messages and the `fetch-transactions` port to the tab; captures the site apps' own request headers with `webRequest` (BMO DPoP, AustralianSuper, Loblaw, Morgan Stanley, generic Bearer), except on paused sites, and hands them to that tab's content script (`get-*-auth`); `parse-pdf` with pdf.js through `runner/pdf.js` (the CTFS, TD, BMO and CommBank statements). |
| `content/common.js` | Shared namespace and utilities (above), `ADAPTER_HOSTS` (the pages and API hosts each adapter declares) and `pageFetch`: the page bridge, then Firefox's `wrappedJSObject.fetch`, then a plain fetch, every one only to a declared host and none following a redirect. |
| `content/page-fetch-bridge.js` | Page-context fetch with the page's session. Answers only its own window and origin, fetches only https URLs on the hosts in its `data-hosts`, follows no redirect, replies only to the page's origin. |
| `content/wealthsimple.js`, `content/ws-page-auth.js` | Wealthsimple GraphQL; the page script reads the OAuth token from the page's storage. |
| `content/td.js` | TD EasyWeb: deposit and credit-card accounts and history, eStatements, the WAW session. |
| `content/td-webbroker.js` | TD WebBroker investment accounts (investment CSV). |
| `content/bmo.js` | BMO accounts and history (DPoP headers from the background). |
| `content/tangerine.js` | Tangerine, pages on www, API on secure.tangerine.ca. |
| `content/ctfs.js` | Canadian Tire Bank: statements parsed from PDFs through the background. |
| `content/ubank.js` | ubank (AU), session key from the page's storage. |
| `content/commbank.js` | CommBank NetBank (AU): Next.js server actions, the site's CSV export. |
| `content/ing.js`, `content/ing-page.js` | ING AU: signed JSON API through the page script (the key lives in the page), CSV export. |
| `content/canadalife.js`, `-boot.js`, `-page.js` | Canada Life group plans: Aura Apex actions through a page script injected at `document_start`. |
| `content/vanguard.js`, `-boot.js`, `-page.js` | Vanguard AU: the app's in-memory token reused by a page script injected at `document_start`. |
| `content/australiansuper.js` | AustralianSuper: apis-v5 with headers captured by the background. |
| `content/morganstanley.js` | Morgan Stanley at Work: RSU releases and grants (investment and grants CSV). |
| `content/fidelity.js` | Fidelity NetBenefits: stock plan activity, RSU grants and tranches. |
| `content/costco.js` | Costco Canada receipts (orders GraphQL on ecom-api.costco.com), `ilconto.receipts` v1; ported to `adapters/costco` (ADR-1004), kept until the adapter is checked on its live site. |
| `content/loblaw.js` | Loblaw banners (PC Express) receipts from api.pcexpress.ca, `ilconto.receipts` v1; ported to `adapters/loblaw` (ADR-1004), kept until the adapter is checked on its live site. |
| `sidepanel/panel.html`, `panel.css`, `panel.js` | The panel: directory of banks and stores, accounts, timeframe, export. |
| `sidepanel/banks.js` | The directory's registry (ids match `detectBank()`), grouping and search. |
| `sidepanel/timeframe.js` | Export ranges ("since last export", full, custom), pure. |
| `sidepanel/panel-storage.js` | Last-export dates and the timeframe choice in `storage.local`. |
| `sidepanel/theme.js` | Light/dark theme applied before first paint. |
| `icons/` | `icon.svg` (Il Conto's icon, `web/public/favicon.svg`, with an extension mark) and its 16, 48 and 128 px PNGs. |
| `lib/pdf.min.js`, `lib/pdf.worker.min.js` | pdf.js 3.11.174 (Mozilla, Apache-2.0, notice kept in the files and `lib/LICENSE-pdf.js.txt`). |
| `tests/*.test.mjs` | `node:test` suites, one per adapter plus the panel helpers, the background, the bridge, the identity and the builds. Synthetic fixtures only. |
| `tests/helpers/load-bank.mjs` | Loads content scripts into a `vm` context with browser stubs and serves `BE.pageFetch` from a fixture function. |
| `runner/background.js`, `runner/runs.js` | The runner's side of the background: one run at a time in its own tab, its guard, settings, capture, agent, realm and teardown, its notice; `adapter-run`, the adapters page's and the popup's messages; the badge. |
| `runner/pdf.js` | PDF statements as text, by code (pdf.js, never a model; ADR-1002, decision 23): the content scripts' `parse-pdf` as it always answered, and a run's `pdf` operation for `ctx.pdf.read` (an adapter declaring `pdf`; only the run's own files; text lines or positioned cells per page, from the page's top; 200 pages, 32 MiB, 20 s; a PDF that doesn't read, or has no text, fails the adapter's account, never the run). |
| `runner/guard.js`, `runner/capture.js` | The network guard (DNR session rules for the run's tab and the institution's workers and popups, a write's `{name}` placeholder as one path segment; Firefox's webRequest body and header checks, a write narrowed to named calls held to them; what it blocked, for the notice) and header capture for `capture_header`, kept per path where it names paths (ADR-1009), and whether a path holds a captured value (`holds`, for the network report, ADR-1037). |
| `runner/privacy.js` | WebRTC and the browser's preconnects off during a run, given back after. |
| `runner/activity.js`, `runner/activity-ui.js` | A run's domains (ADR-1002, decision 14): contacted, not contacted and blocked (what the runtime refused too), counted by host (read or write, counts, first and last time only), what each domain is (a known blocked host its note, decision 18), and the adapter's own requests by method, host and path with status and size, checked again, never a query (ADR-1037), kept per adapter's last run with how it ended and shown live, each run a card (three coloured counts, the requests apart, three boxes, "What's this?"), in the popup and the adapters page; the Network section under the export page's and the side panel's log (decision 17), with "Who owns it?"; the record as Il Conto's network report for the export (`report`); and each tab's domains while the person browses a supported site (ADR-1021): allowed, outside the list (not blocked), blocked where the guard holds the tab's requests during a run (its own scope), each host from one source, kept per tab in the session, live in the popup and the side panel. |
| `runner/watch.js` | The watcher the background puts into a supported site's page while the person browses it (ADR-1021): the hosts of the page's navigation and resource timing, with times and counts, told to the background; nothing else. |
| `runner/rdap.js` | Who registered a domain (ADR-1002, decision 17): asked only on the person's click, from the background, over RDAP at the registry IANA's bootstrap names; its own allowlist, GET without cookies, 10 s, 64 KiB, answers kept a day. |
| `runner/pause.js`, `runner/injection.js`, `runner/pause-ui.js`, `runner/popup.html`, `popup.js`, `popup.css` | The kill switch: the person's pauses, the content scripts registered without the paused sites, the pause's controls (the popup's and the side panel's, with "Details of <adapter>" for the tab's site and "Adapters and their details"), the toolbar popup (the panel, the pause, the last notice; its own size, as a popup has none). |
| `runner/realm.html`, `realm.js`, `scope.js`, `host.js` | The realm a bundled adapter or a recipe runs in: Il Conto's runtime, the adapter's wrapped file called with its scope, the runtime's `Host` over messages; a local adapter's `ctx`. |
| `runner/agent.js`, `runner/page-world.js` | In the tab, per run: requests with the page's session, downloads, storage reads, page code through the main-world bridge (a bundled adapter's functions first). |
| `runner/user-world.js`, `runner/user-script-api.js` | A local adapter's code as a user script (Chrome's userScripts world, Firefox's user script and its API script). |
| `runner/export-all.js` | The person's sources and "Export all" (ADR-1005): each source run in turn through the runner, its end said, its data sent to Il Conto after its run with its network report (ADR-1037; what Il Conto did with its rows counted, ADR-1052), its files kept; "Sign in" for a signed-out site (the manifest's `sign_in_url`, else the source's page); "Export everything again" forgets a source's last exports (ADR-1052). |
| `runner/ilconto.js` | The person's Il Conto: its address, the device grant with `ilconto-extension` (`import:write`), naming this installation (its kept id, "<browser> on <OS>"), tokens refreshed and revoked, the import API's review batches, grants and receipts (with the adapter's provenance), a source run's network report (`PUT`). |
| `runner/formats.js` | A run's outputs as files (bank, investment and grants CSVs, `ilconto.receipts`, its downloads) and as the import API's bodies (review batches with provenance, under Il Conto's run source). |
| `runner/export.html`, `export-page.js`, `export.css` | The export page: connect to Il Conto, the sources, "Export all" with "Export to Il Conto" and "Save files", each source's end; "Export everything again", confirmed first. |
| `runner/community.js`, `runner/adapters.html`, `adapters.js`, `adapters.css` | Local adapters in `storage.local`, added once the person approved their domains (again when an update adds one); the adapters page and the user-scripts guide. |
| `runner/adapter-details.html`, `adapter-details.js` | One adapter's Details page (ADR-1002, decision 15): who made it and where it came from with the SHA-256s of its installed files, the domains it may reach and why, its known blocked hosts with their notes (decision 18), its writes, its capabilities in plain sentences, what it produces, its code read-only, its last run's domains and notice; when it is an export source, its last exports and "Export everything again" (ADR-1052). |
| `adapters/<name>/` | Bundled adapters (ADR-1003): `adapter.json`, `adapter.js`, and their tests' `harness.json`, `expected.json` and synthetic `pages/`. Ported so far: Tangerine, TD EasyWeb, TD WebBroker, BMO (X-3a); ubank, ING, CommBank, Vanguard, AustralianSuper, Canada Life (X-3b); Wealthsimple (X-3c); Costco, Loblaw (X-4, ADR-1004). Their content scripts stay for the panel until each is checked on its live site. |
| `tests/helpers/bundled.mjs`, `tests/helpers/harness-<stream>.mjs`, `tests/helpers/pages.mjs` | Which stream ported each bundled adapter; a bundled adapter's run in Node on its pages (Il Conto's harness in JavaScript), one per stream (ADR-1003, "One layout, a harness per stream"); what a site's own scripts give page code. |
| `tests/adapters-<stream>.test.mjs`, `tests/adapter-<name>.test.mjs` | Every bundled adapter's manifest, read-only rules, harness run and pages; each adapter's own cases (the coverage gate: 100% of every `adapter.js`). |
| `adapters/costco/`, `adapters/loblaw/` | Costco and the Loblaw banners' receipts as `ilconto.receipts` v1 (ADR-1004): Costco's orders GraphQL with the page's stored token and its declared refresh; PC Express with the headers the page sends its API. |
| `runner/catalogue.js`, `runner/minisign.js`, `runner/catalogue.html`, `catalogue-page.js` | The catalogue: the person's signed repositories, their entries (code adapters and recipes), adding once approved, updates that ask for more waiting for approval, "Copy as a new adapter"; minisign's signatures (Ed25519 by Web Crypto, BLAKE2b for prehashed ones); its page. |
| `scripts/build-libs.mjs` | At build time: `vendor/libs/libs.js` (`IlContoLibs`), @noble/hashes' BLAKE2b, fflate's zip writer and nanotar's tar writer from the locked dev dependencies, with their licences. |
| `vendor/ilconto/` | Il Conto's runtime, recipe adapter and recipe runner, built from one commit (`PIN.json`). |
| `scripts/build-adapters.mjs` | At build time: each bundled adapter and the recipe runner wrapped for the realm, page functions for the bridge, `runner/adapters/bundled.json`. |
| `scripts/pin-ilconto.mjs`, `scripts/check-pin.mjs` | Pins Il Conto's files (and `--check`, the sync check); holds the tree to `PIN.json`. |
| `scripts/build-catalogue.mjs`, `catalogue/adapters.json` | The extension's signed catalogue (ADR-1016): one `adapters` pack per bundled adapter (its manifest, code and the code's SHA-256, description and changes per version from `catalogue/adapters.json`, review, maintainers, synthetic fixtures), `index.json` and its minisign signature, held to Il Conto's pinned schemas and to `runner/catalogue.js`'s checks; `--new-key` makes a minisign key pair. |
| `.github/workflows/release.yml` | On the newest tag only (an older one never rolls the catalogue back): every CI check, both builds zipped with their SHA256SUMS on the GitHub release, the catalogue signed with the release environment's key and published on GitHub Pages, the release a draft until Pages serves it (ADR-1016). |
| `tests/runner-*.test.mjs`, `tests/scripts-*.test.mjs` | The runner's and its scripts' unit tests (the coverage gate: 100% of their lines). |
| `tests/browser/` | Browser tests: Chromium (Playwright) and Firefox (WebDriver BiDi) with a test build, synthetic `*.example` sites over a local proxy; Il Conto's examples and recipe conformance cases, the bundled adapters on their synthetic pages (the proxy answering their own hosts locally) and the guard during their runs, the guard, local adapters, the pause, Export all (against a stand-in Il Conto on 127.0.0.1, `tests/browser/ilconto.mjs`, and Il Conto's release binary with `ILCONTO_BIN`), the catalogue (a local signed repository, and the release's as `scripts/build-catalogue.mjs` signs it), each page's build line and the repository's root refused for want of a manifest; `*.test` hosts the test build may not reach. |
| `tests/fixtures/catalogue/rsign/` | An empty synthetic index signed by the minisign crate Il Conto signs with: the extension reads Il Conto's signatures. |
| `tests/fixtures/catalogue/rsign-key/` | A test key pair made by `rsign generate -W` (scrypt over an empty password), which the catalogue's tests sign with: never a release's key. |
| `tests/fixtures/ilconto/` | Il Conto's synthetic pages, examples and conformance cases, and the catalogue's index and `adapters` pack schemas with its synthetic pack, pinned with the runtime. |
| `docs/adr/` | The extension's decisions (Il Conto's sequence). |
| `docs/superpowers/` | The designs and plans each adapter was built from (history). |

## Where the port will cut

- **Per-adapter code** is one `content/<bank>.js` (plus its page scripts) against
  `BankExtract`'s client interface: each becomes an adapter package with a manifest of hosts
  and capabilities (design, the adapter package; ADR-1003). `ADAPTER_HOSTS` in `common.js` is the
  interim list of those hosts. A ported site's content script stays until its adapter
  is checked on the live site (the panel uses it, and it still reads statement PDFs); every site
  is ported, CTFS in the extension only (ADR-1003: Il Conto's read-only rules refuse its profile call).
- **Header capture** in `background.js` (per bank today) becomes the `capture-header`
  capability, for named headers to named hosts.
- **Page scripts** (`*-page.js`, `ws-page-auth.js`) become the `page-script` capability.
- **The read-only guard** (design Decision 2) holds adapters' runs (ADR-1002); the clients
  above still rely on the bridge and `pageFetch`'s host checks until they are ported.
