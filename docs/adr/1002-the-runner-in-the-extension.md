# ADR-1002: The adapter runner in the extension

- Status: Proposed
- Date: 2026-11-24 (decisions 14 to 18: 2026-11-25; amended 2026-11-27 and 2026-11-29, below; decisions 12 and 17 amended by ADR-1041, 2026-11-28)
- Builds on Il Conto's ADR-0987 (the adapter package, manifest and runtime), ADR-0988 (recipes on the runtime through jco) and ADR-0989 (the remote browser's runner); stream X-2 of Il Conto's `docs/superpowers/plans/2026-11-23-equity-adapters.md`, calls 13, 17 and 18, design Decisions 1, 2 and 5, the user's two additions to X-2 of 2026-11-24 and their request of 2026-11-25 (below)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for both repositories)

## Context

The bank-adapters design (`docs/superpowers/specs/2026-11-23-bank-adapters-design.md` in Il
Conto) runs the same code adapter, against the same `ctx`, in Il Conto's browsers and in the
user's own browser through this extension. Its Decision 1 makes the extension store-listed:
bundled adapters ship with releases, recipes are data from the catalogue, and community code
adapters run only through the browsers' user-script facility. Decision 2 makes the declared
hosts the hard boundary in every runner (Chrome `declarativeNetRequest` per tab while a run
goes on, Firefox `webRequest`), with the read-only checks always in `ctx.fetch` and at the
network layer as far as the browser allows: method and URL in Chrome, everything in Firefox.
No `debugger` API. Decision 5 runs recipes on Il Conto's engine compiled with jco. The plan's
call 13 has the extension consume `adapters/runtime` as a pinned dependency with a sync check;
call 17 leaves the sandbox to the builder: bundled adapters in the content script's isolated
world, community ones as user scripts, `page-script` in the main world.

What the browsers allow, measured in Chromium 145 and Firefox 153 (2026-11-24): an MV3 content
script can't `eval`, and compiles WebAssembly only where the page's own policy allows it;
Firefox's MV2 content scripts can `eval` and compile WebAssembly; neither runs code in the
page's world past a policy without `unsafe-eval`, except an extension file (`<script src>`)
or, in Chrome, a user script; `declarativeNetRequest` session rules with `tabIds`,
`requestMethods` and `regexFilter` block without host permissions in both, while Firefox's
`webRequest` sees only hosts the extension may reach; SES locks an extension page and Chrome's
user-script world, but not Firefox's user script, whose DOM constructors are the page's.

### The user's additions of 2026-11-24

Two requirements the user added to X-2 on 2026-11-24, in their words:

- The allowed domains (15:32): "each bank or supermarket provider plugins should have a
  plaintext list of domains that are allowed... If the script attempts to contact other
  domains, we block and notify the user". They doubted that the extension can tell the
  script's requests from the bank page's own. It can't, so it doesn't try: **the whole run is
  guarded**, and the notice never says who sent what (decisions 2, 3 and 10 to 12).
- The kill switch (15:43): "if the user has the extension but wants to navigate a 'supported'
  bank website without interference, we should offer a kill switch for the extension so they
  can do it without turning off the extension" (decision 13).

### The user's request of 2026-11-25

On the notice (10), in their words: "ideally we want to show what domains have been
contacted, which have not, which have been blocked, and show what each domain is"
(decision 14).

The same day, asked whether each adapter should have a page saying all of what it is and may
do, with its code, they answered "yes please" (decision 15).

Later that day, on the export logs: "under the log section when we run the export, we should
show the list of domains contacted and what's being blocked and authorized, plus the lookup to
verify what that domain is for / who owns it"; then "I meant, under the log section we could add
a new section 'network' or something similar", and "this is in the page of the export, where we
already selected the adapter" (decision 17).

## Decision

1. **Il Conto's runtime is pinned, built, into `vendor/ilconto/`.** `scripts/pin-ilconto.mjs`
   (`ILCONTO_REPO=<checkout> node scripts/pin-ilconto.mjs --rev <commit>`) exports one Il Conto
   commit with `git archive` (it only reads the checkout), installs its `adapters/` workspace
   from the lock, runs `npm run gen` (the validators, and the recipe runner's component built
   with the wasm cargo and transpiled, ADR-0988), and bundles with Il Conto's own esbuild:
   `adapter-runtime.js` (the runtime, global `IlContoAdapterRuntime`, MIT OR Apache-2.0 with
   SES, graphql and ajv), `recipe-adapter.js` (`recipeManifest` and the safe-action rules, on
   that global) and `recipe-runner.js` (ADR-0988's bundle). It copies the synthetic fixtures the
   tests run (Il Conto's examples, the example site's pages, the recipe conformance list) into
   `tests/fixtures/ilconto/` at Il Conto's paths. `vendor/ilconto/PIN.json` records the commit,
   each built file's SHA-256 and each fixture's git blob; `scripts/check-pin.mjs` holds the tree
   to it on every CI run, and `--check` rebuilds from the commit and compares (the sync check,
   run where Il Conto is checked out). The build is the same on every machine: one work folder,
   source paths remapped for cargo. Pinned now: `eq/a-3` at `5a54ff58c` (the runtime of A-2 to
   A-5 and A-11, and A-3's last commit for the recipes).
2. **A run, one at a time, in a tab the runner owns** (`runner/runs.js`): the adapter is
   resolved (bundled, a recipe entry, or a local adapter) and its manifest read by the runtime;
   where the person paused the extension (13) a run by hand is refused and a scheduled one, or
   one of "Update all", is reported as skipped; the page must be on one of its hosts and the
   extension must be allowed to reach them. The guard goes on (3) **before the run's tab
   exists**, WebRTC and the browser's preconnects go off (11), then the run's tab opens: a copy
   of the person's tab (`tabs.duplicate`, which keeps its history and session storage, so the
   person's session goes with it), or for a scheduled run a new background tab, guarded on
   `about:blank` before it goes to the adapter's page. The person's own tabs are never the
   run's. Header capture follows for `capture_header`, whose page is loaded again so the page's
   own calls send the headers (a header not sent yet is waited for, up to 15 s: ADR-1003
   decision 8); the agent goes into the tab (5); the adapter runs in a realm
   (4); every operation the runtime's `Host` asks for comes to the background, which checks it
   again against the manifest (requests with the runtime's `checkRequest`, storage keys,
   captured headers and hosts, outputs, capabilities, a 64 MiB limit on files) before the
   agent, the capture or the run's outputs do it; any refusal of the background's ends the run
   `failed` with its code, whatever the runtime reports. **The run ends before the guard
   does**: everything a run takes is kept on a stack and given back in the reverse order, the
   realm, the agent, a local adapter's world, the capture, then **the run's tab and every tab
   opened from it close** (so code page code planted sends nothing after the run), the
   browser's settings come back, and only then the guard goes. A run that ends while it starts
   (its tab closed, the ten-minute limit, a pause) answers its report at once, gives back what
   it took so far, and gives back whatever it was still waiting for (the guard's rules, a tab,
   an offscreen document) as soon as that comes: nothing outlives a run. The report (the
   outcome, outputs, files, progress, logs, the run's notice (10), and the adapter's kind, id
   and version for provenance) is the extension's to send to the person's Il Conto or save as
   files (X-5).
3. **The guard** (`runner/guard.js`): `declarativeNetRequest` session rules in both browsers,
   the same rules in two scopes: **the run's tab** (`tabIds`), and **what the institution's
   pages start outside it** (`initiatorDomains`: the manifest's hosts, in every tab but those
   open when the run started), which holds their shared and service workers (no tab), and the
   popups, frames and tabs opened from the run's tab. Plus nothing at all from the extension's
   own pages outside a tab (the realm). In each scope, by priority: (1) everything blocked;
   (2) any method but GET, HEAD and OPTIONS to a declared host blocked, as a write; (3) GET,
   HEAD and OPTIONS allowed to each host (https, the host exactly, `*.x` for hosts under x),
   and POST to each declared write's URL (any query; as url filters, ADR-1003), and, since
   decision 29, GET of the page's own files (scripts, style sheets, images, fonts) from under
   the institutions' registrable domains (and, since decision 31, its reads and `other`s
   there), and GET of each declared third party's scripts (and reads, where it may) from its
   host as written (decision 31); (4) a method override in the URL
   (`_method`, however percent-encoded) and a GraphQL mutation or subscription in a `query`
   parameter (or one with a letter percent-encoded, which would hide the keyword) blocked, and
   the method-override headers removed from requests to the declared hosts (a `modifyHeaders`
   rule; DNR has no condition on request headers, so it can't block them). Every rule names
   every resource type the browser lists (`declarativeNetRequest.ResourceType`): one naming
   none leaves the top frame out in Chrome, which would let page code navigate the run's tab
   anywhere, and Firefox has types of its own (beacon, speculative). Firefox adds blocking
   `webRequest` listeners on the same two scopes running the runtime's `checkRequest` on every
   request it may see (bodies: GraphQL mutations, a GraphQL-only write taking anything else)
   and refusing method-override headers. Rules use ids from 1,000,000, cleared when the
   background starts. **Hosts the extension has no host permission for** (anything but the
   adapters' hosts, unless the person granted the optional `https://*/*`): DNR's `block` and
   `allow` need no host permission in either browser, so the catch-all block (1) covers them,
   in the run's tab and from the institution's workers and popups; `webRequest` sees only
   hosts the extension may reach, so Firefox's body checks and the notice's methods (10) are
   for those hosts only; the `modifyHeaders` rule needs host permission, and has it, since
   it applies to the declared hosts only. The browser tests send to `*.test` hosts, which the
   test build may not reach, and check that the proxy never sees a connection to them.
4. **Bundled adapters and recipes run in a realm page of their own** (`runner/realm.html`): an
   offscreen document in Chrome (reason `DOM_PARSER`), a frame of the background page in
   Firefox; one per run, closed when it ends. It isn't the content script's isolated world
   call 17 names: there a recipe's WebAssembly fails on any bank page whose policy lacks
   `wasm-unsafe-eval`, the adapter would share the bank page's DOM, and SES would lock the world
   the existing content scripts run in. The realm's policy is the extension's
   (`script-src 'self' 'wasm-unsafe-eval'`); it reaches the page only through the background.
   An extension page can't `eval`, so the build wraps each bundled adapter
   (`scripts/build-adapters.mjs`) as
   `__ilcontoAdapterFile(function (scope) { with (scope) { return (function () { "use strict"; <adapter.js> }).call(undefined); } })`,
   checked with acorn to parse alone and as exactly that shape, and the realm loads the file,
   locks the realm (SES, the runtime's `loadAdapter`) and calls it with the scope
   (`runner/scope.js`): every free name resolves there, to JavaScript's own globals and what
   Il Conto's compartment gives an adapter (DOMParser, URL, URLSearchParams, the text codecs),
   nothing of the page (no `document`, `chrome`, `fetch`, storage or timers), and no name can be
   set. The recipe runner is wrapped the same way, its scope adding the recipe
   (`ILCONTO_RECIPE`), WebAssembly and the timers (bound to the realm). Messages between the
   realm and the background are JSON text, so no object crosses between the locked realm and
   the background's (Firefox refuses some).
5. **The agent in the tab** (`runner/agent.js`, injected into the top frame per run) does, for
   the background only and for the run that said hello, what needs the page: requests with the
   page's session (Firefox: the page's own `content.fetch`, its init copied into the page),
   redirects followed under the guard; downloads (named by Content-Disposition or the URL);
   reads of `localStorage`, else `sessionStorage`; and page code through the page-world bridge
   (`runner/page-world.js`, an extension file the page's policy lets run). Pages that forbid
   `eval` are common, so for a bundled adapter declaring `page_script` the build writes every
   function in its `adapter.js` into `<id>.page.js`, which the agent injects first: the bridge
   calls the function whose source `ctx.page.run` sent, and compiles only code it doesn't have.
   The bridge answers only its window and origin, with the run's nonce.
6. **Local (community) adapters run only as user scripts** (`runner/user-world.js`; design
   Decision 1): their code in a world of the bank's tab, Chrome's `userScripts` world of the run
   (`userScripts.execute`, its policy allowing `unsafe-eval`, with messaging) or Firefox's user
   script (the MV2 `userScripts` API, registered for the tab's origin, the page loaded again,
   with `runner/user-script-api.js` giving it two functions to send and receive text). The
   world is locked (SES's `lockdown`) and the code evaluated in an SES compartment with an
   adapter's globals and Date and Math, as Il Conto's bridge (ADR-0989). **Its `ctx` stays in
   the realm** with the runtime: every call the code makes goes to the background and on to the
   realm, which runs it on the runtime's `ctx` and answers, so every check, the secret checks
   included, is made out of the code's reach, Firefox's unlockable runtime notwithstanding.
   Chrome runs its page code as a user script in the page's world (past the page's policy);
   Firefox through the page bridge. Firefox's script is registered for the page's origin (its
   MV2 `userScripts` has no tab condition), the run's tab loaded again for it, and it is
   unregistered as soon as the run's tab connects, so another tab of that origin gets it only
   for that moment (and is refused the run's port: the adapter's code never reaches it). Local adapters are kept in `storage.local` with their
   manifest checked by the runtime, never under a bundled adapter's id, up to 1 MiB, review
   state `local`.
7. **The adapters page** (`runner/adapters.html`, linked from the panel) lists the bundled and
   local adapters (maintainer, the domains each may reach, what each may send,
   "shipped with the extension" or "local, unreviewed", `page_script` and `capture_header`
   flagged "needs trust"), and adds a local adapter from its `adapter.json` and `adapter.js`
   **once the person approved, in plain text, what it may do**: the domains it may reach, its
   writes, the capabilities that need trust, the storage keys it reads and whether it
   downloads (`adapter-review`), with "Approve and add". **An update** (a local adapter of the
   same id) shows the version it replaces and the domains it adds, with "Approve and update";
   the background keeps the domains the person approved with the adapter and refuses an
   install naming a domain the person wasn't shown (`approval_missing`). Then it asks the
   browser for its hosts (optional host permissions `https://*/*`). It removes one (each
   Remove button named for its adapter), and is the **first-time guide** to user scripts:
   from Chrome 138 the person switches on Allow User Scripts on the extension's details page
   once (the page opens it, lists the steps, and Check again confirms); Chrome 135 to 137 have
   no such switch, and allow user scripts only in Developer mode, which the guide says instead
   (the version from the user agent); Firefox needs nothing; a browser that can't run them says
   to update it.
8. **What goes**: the background's `proxy-fetch` (and `bgFetch`, which nothing used) with its
   cookie injection and Origin rewrite, and the `cookies` permission; Wealthsimple's token is
   read from its requests without the blocking listener.
9. **Permissions added**: Chrome `scripting`, `offscreen`, `declarativeNetRequest`,
   `userScripts`; Firefox `declarativeNetRequest` and `user_scripts`; both `privacy` (11),
   `alarms` (13), the optional `https://*/*` host permission, the extension pages'
   `wasm-unsafe-eval`, and the bridge files as web-accessible resources (Chrome: dynamic
   URLs). The toolbar button opens a popup (`runner/popup.html`: the panel, the pause, the
   last notice) instead of the panel.
10. **One notice per run** of what the guard blocked: "During this run, something on the page
   tried to reach <hosts>. It was blocked. <Adapter> may reach only <its domains>.", with each
   blocked host's method and time, never its query or body, and never saying the adapter sent
   it. It is in the run's report, and the last one is kept (`storage.local`) for the toolbar
   popup, with a "!" on the badge until the person dismisses it. The hosts come from
   `webRequest.onErrorOccurred` (`net::ERR_BLOCKED_BY_CLIENT`, Firefox `NS_ERROR_ABORT`) for
   the run's two scopes, with the method, for the hosts the extension may see, and from the
   page's own resource timing, which lists a blocked request too (`runner/agent.js`), for the
   others (no method there). **A blocked write** (anything but a read to a declared host, a
   method override, a mutation) **fails the run** (`write_blocked`), and so does **a request
   of the adapter's own** (`ctx.fetch`, a download) the guard blocked, a redirect off its hosts
   (`request_blocked`: a failed request waits up to a second for the browser's block event,
   which comes a little after the page's error); requests to other hosts in a read-only run (the page's trackers) are
   listed only.
11. **What the network layer never sees is off during a run** (`runner/privacy.js`): WebRTC
   (Chrome `privacy.network.webRTCIPHandlingPolicy` `disable_non_proxied_udp`: no UDP that
   doesn't go through a proxy, so no STUN, no TURN over UDP, no direct peers; Firefox
   `peerConnectionEnabled` off: no `RTCPeerConnection` at all) and the browser's network
   predictions (`networkPredictionEnabled` off in both: no preconnects, no DNS prefetching for
   `<link rel=preconnect|dns-prefetch>`; a `prefetch` is a request, which the rules block).
   Each setting is cleared after the run, which gives back the person's (or another
   extension's) value; a setting another extension holds that isn't already as safe stops the
   run (`privacy_locked`); a background that stopped mid-run clears them when it starts.
12. **The existing content scripts are registered by the background** (`runner/injection.js`,
   listed in `content/scripts.json`, each site's `content/common.js` first as the manifests'
   order had it): the manifests' `content_scripts` can't be held back for a paused site.
   Chrome `scripting.registerContentScripts` (kept across sessions, changed only where the
   pause changed them), Firefox `contentScripts.register` (each time its background starts).
   (Retired by ADR-1041, 2026-11-28: the content scripts, `content/scripts.json` and
   `runner/injection.js` are gone; every site is an adapter run under the guard, and the pause
   still holds every run, the guard and the watcher.)
13. **The kill switch** (`runner/pause.js`, the toolbar popup): "Pause on <site>" (every
   adapter's and content script's domains for the site the tab is on) and "Pause everywhere",
   until the person resumes, for an hour (an alarm ends it) or until the browser restarts.
   While a site is paused nothing of the extension runs on its pages: the content scripts are
   registered with its domains as `excludeMatches` (none at all while paused everywhere), and
   its open pages load again without them (so what was already in them stands down); no run
   starts there, so no guard rule, no user script and no header capture applies; the existing
   adapters' header captures skip its requests; a run going on there stops at once, its guard
   gone and its tab closed. Resume gives it all back (the pages load again with the content
   scripts). A scheduled or "Update all" run on a paused site reports `skipped`, "paused by you
   in the extension", which X-5 sends to Il Conto (A-10's run list and reminders show it, not as
   a failure, and link to resuming). The popup and the badge ("off", per tab or everywhere)
   say it plainly: "Paused on <site>, until ...", with Resume. The pauses are kept in the
   extension's local storage only (`storage.local`, and `storage.session` for "until the
   browser restarts"), never synced. A failure under the pause never hides it (the user's
   report of 2026-11-25, "The operation was aborted" and no Resume): the background answers
   the pause holding on a tab whatever else failed (its start, a read the browser aborted:
   read again, never kept failed), a pause once kept holds even if applying it then failed
   (tried again at the next ask), and the controls show the state again after every action,
   saying a failure in a plain sentence by its code, never the error's own words; an abort
   that left the pause as asked is no failure.

14. **A run's domains** (`runner/activity.js`, shown by `runner/activity-ui.js`; the user's
   request of 2026-11-25): while a run goes on, every request of the run is counted by host,
   as the guard sees it: **Contacted** (the allowed domains the run's tab or its requests
   reached: `webRequest.onResponseStarted` and `onBeforeRedirect` in the guard's two scopes,
   never the browser's cache or the extension's own files), **Not contacted** (the manifest's
   hosts nothing reached) and **Blocked** (what the guard refused: its `onErrorOccurred`
   events with their method, and the page's own timing for hosts the extension may not see,
   method not seen), each with its read and write counts and its first and last time, and
   for Blocked whether any was a write (a method other than GET, HEAD and OPTIONS, or the
   guard's write verdict). **Nothing else is kept**: no path, query, body or header; as for
   the notice, the counts are the whole run's and nothing says the page or the adapter sent
   a request (decisions 2 and 10). The page's timing is asked for every two seconds, so the
   view is live: the background keeps the run's record in `storage.local`
   (`ilconto.activity`, the last run of each adapter only), written at most every 500 ms and at
   once when the run ends; a run a stopped background left live is marked ended when it
   starts. The toolbar popup and the side panel show the latest run (live while it goes on),
   the adapters page each adapter's last run ("It has not run in this browser yet."), all from
   storage, so every copy shows a change at once. Each group has a heading with its count
   ("Contacted (2)"), its rows in a list named by it, and a summary line (a status) says the
   counts; the rows wrap at the popup's 340px and at 200% zoom; plain English, as the rest of
   the extension. **What each domain is**, in this order: under one of the adapter's
   institutions' registrable domains, "<Institution>'s own site"; under a declared third
   party's domain, the purpose the manifest gives it (`purposeOf`: since the pin moved to
   Il Conto's ADR-1009, 2026-11-25, a host may be `{host, purpose}`, and the host's own
   purpose comes first, then a declared third party's; an institution's own host shows its
   purpose too, "<Institution>'s own site: <purpose>"); one of the manifest's
   hosts otherwise, "One of <Adapter>'s domains"; any other domain "Not one of this adapter's
   domains; not in a known list". A blocked host the manifest lists as known blocked says its
   note first, instead of all of these (18). **No list of domains' owners and kinds is bundled**: every
   maintained one checked (2026-11-25) is non-commercial, which AGPL-3.0-or-later distribution
   (and the extension stores) can't carry: Ghostery's TrackerDB
   (`github.com/ghostery/trackerdb`, CC BY-NC-SA 4.0), whose data WhoTracks.me's site and
   AdGuard's companies database (`github.com/AdguardTeam/companiesdb`, labelled CC BY-SA 4.0,
   but "basically the Whotracks.me database converted", its own entries edits of it) are
   built on; DuckDuckGo's Tracker Radar and tracker blocklists (CC BY-NC-SA 4.0); Disconnect's
   tracking protection list (CC BY-NC-SA 4.0, also in Mozilla's shavar lists). Of the rest,
   Exodus Privacy's tracker list (its API, `reports.exodus-privacy.eu.org/api/trackers`) states
   no licence for its data and lists Android SDKs; webXray's domain owner list has no
   maintained copy (the forks found were last changed in 2015 and 2021); EasyPrivacy (GPL-3.0
   or CC BY-SA 3.0) has filter rules, no owners or kinds. `classify` takes a known list as a
   function (organisation and category per host; a domain it doesn't hold is "Unknown"), so
   one with a compatible licence goes in with its licence file, its version and a refresh
   script; none is used now. Here (the popup, the adapters page) nothing is looked up outside
   the browser and no row links anywhere; the export page's and the side panel's Network
   section (17) adds a lookup the person asks for. While the person browses a supported site,
   with no run, each tab's domains are recorded and shown too, with the lookup (ADR-1021).

15. **An adapter's Details page** (`runner/adapter-details.html?id=<id>`, `adapter-details.js`;
   the user's request of 2026-11-25), for every adapter the adapters page lists (bundled, a
   code adapter or a recipe from the catalogue, local), opened from the adapters page (a
   "Details" link per adapter, named for it, styled as a button so it is seen), from a run's
   domains (14: the adapter's name in the summary line, which opens the page in a tab of its
   own), and from the popup and the side panel (the user's report of 2026-11-25: in Firefox
   they found it only behind the panel's ⚙): the pause's controls (13) show "Details of
   <adapter>" after the site's controls (Resume stays first for the keyboard) for each
   adapter of the tab's site (the background's
   `pause-state` gives the site's adapters), and "Adapters and their details", a text link to
   the adapters page; each opens in a tab of its own. It says, as installed:
   **who** (name, id, version, maintainer, licence, countries, institutions with their
   domains, where it came from: shipped, a catalogue repository by name and address, reviewed
   by whom or unreviewed, or local and unreviewed) and **SHA-256s**, made in the page with Web
   Crypto from what is installed: adapter.js (a bundled adapter's taken out of the wrapped file
   the realm runs, `scripts/build-adapters.mjs`'s wrapper, so it is the code that runs), and
   adapter.json (a bundled adapter's file as shipped, `runner/adapters/<id>.adapter.json`; a
   local adapter's text as the person chose it, which must read as its manifest; a catalogue
   adapter's written as "Copy as a new adapter" writes it, the pack holding the manifest as an
   object), kept as text since Chrome's storage reorders an object's keys; for one from the
   catalogue, the pack's SHA-256 in the signed index and its adapter.js's, which the page
   compares with the installed code's. **The domains it may reach** (`hosts`), each with the
   reason the manifest gives (the institution's own site, with the host's purpose; the host's
   own purpose, else a declared third party's: `purposeOf`, as in 14), `*.` hosts said as
   any host under the domain, and the institutions' own domains; **its writes** (method and URL,
   GraphQL queries only, operation names if a manifest declares them, a token refresh) and one
   line that everything else that writes is blocked; **its capabilities**, each in a plain
   sentence of what it lets the adapter do and why it matters, `page_script` and
   `capture_header` flagged "Needs trust" as the catalogue flags them; **what it produces**;
   **its code** read-only in a monospace block, a line number per line drawn by the page's
   style (so selecting and Copy give the code alone), scrolling inside the block, labelled by
   its heading and reached by the keyboard, never run and not highlighted (no library); a
   recipe as its JSON; and **its last run**: its domains (14) and the last run's notice when it
   is this adapter's (the extension keeps the latest run's only; otherwise the page says why
   there is none). A heading per section; plain English; nothing loads from the network and
   nothing is looked up: the background answers `adapter-details` from the extension's own
   files and storage.
16. **Only a build loads, and it says which code it is** (the user's report of 2026-11-25: a
   browser had loaded the repository's root and ran unbuilt code). The manifests are
   `manifests/firefox.json` and `manifests/chrome.json`; the root has none, so Chrome's Load
   unpacked and Firefox's Load Temporary Add-on refuse it ("manifest missing"), and only
   `dist/chrome` and `dist/firefox` load. `scripts/build.sh` stamps each build
   (`scripts/build-info.mjs`): the package's version, the git commit (short hash, `-dirty`
   when a tracked file differs from it, `unknown` in a copy without git) and the build's date
   to the minute in UTC (`SOURCE_DATE_EPOCH` if set), one stamp for both builds, in
   `build-info.json` and as Chrome's `version_name` (chrome://extensions shows it). Firefox's
   manifest doesn't get it: Firefox (153) knows no `version_name` and warns of it as an
   unexpected property. The popup, the side panel and the Details page end with "Build
   <version> · <commit> · <date>" in small text (`runner/build-info.js`), read from the
   build's own `build-info.json`; without one it says to build with `scripts/build.sh` and
   load a build. The browser tests check each page's line against the build's file in both
   browsers, and that a fresh profile refuses the root (Chromium's DevTools
   `Extensions.loadUnpacked`, Firefox's BiDi `webExtension.install`).

17. **Network, under the export logs** (`createNetworkUi` in `runner/activity-ui.js`,
   `runner/rdap.js`; the user's request of 2026-11-25, above). (Amended by ADR-1041,
   2026-11-28: the side panel has no log or Export view any more; it is the sources page, and
   its Network section is at its foot, showing the export's runs while one goes on or was asked
   for from the panel, else the active tab's site's adapter's last run. The three groups and
   the adapter's requests are the shared pages' `networkGroups`, in their words.) **Where**: a section titled
   "Network" right under the log, on the export page (under "Export all"'s results) and in the
   side panel (under its Log, in its Export view; the side panel's copy of 14 at its top goes,
   the popup keeps its own). It shows the run of the adapter chosen there: on the export page the
   adapters of the export going on (or the last one), only their runs from its start; one source
   (its "Export <name>", or an export of one) is its three groups (14) with its summary as a
   status and one "Details of <adapter>" link (15), no adapter heading; only where one action
   runs several adapters ("Export all" of more than one source) a part per adapter, headed by
   its name, a link to its Details page. In the side panel, the latest run of the adapter whose
   institution or hosts hold the window's active tab's site (never the panel's own tab), as the
   pause's controls follow it. Live while a run goes on, then its last run (14's records, from
   storage), drawn again only when what it shows changed, the focus kept on the same control.
   **Who owns a domain**, on each row of the three groups, only when the person clicks "Who owns
   it?" (named for its domain): an RDAP lookup (RFC 9083) of the registrable domain (the
   institution's or declared third party's domain the manifest names when the host is under it;
   else the host's last two labels, then three, then four, until the registry knows one: a
   registry answers 404 for a public suffix such as `co.uk`; no public suffix list is bundled)
   at the registry's own RDAP server, which IANA's bootstrap (`data.iana.org/rdap/dns.json`,
   RFC 9224) names for its top-level domain: the bootstrap kept in `storage.local` and read again
   once a week (the old one kept if that fails). Before the first lookup it says once, with an
   "Ask <server>" button (the focus on it) and "Not now": "This asks <server> who registered
   <domain>. The bank isn't told."; the person's yes is kept, and only the bootstrap (which names
   no domain) is read before it. The answer shows the registrant organisation if published, else
   says plainly that the registry redacts it ("as most do for privacy": a redacted vCard value,
   or RFC 9537's `redacted` naming the registrant) or doesn't publish it (a thin registry's
   answer); a registrant without an organisation is a person, whose name isn't shown; the
   registrar, the registration date, the server asked and when, and a link to the raw RDAP
   answer (`rel="noopener noreferrer"`). A failure is said by its code, in a sentence, never in
   the error's own words. **The fetch**: the background's (never the bank's tab), with its own
   allowlist: the bootstrap's address and URLs under the RDAP servers it names, https only, no
   user name or password; GET only, `credentials: 'omit'` (no cookie), no referrer,
   `cache: 'no-store'`, `redirect: 'error'` (a redirect could leave the allowlist), 10 s at most,
   at most 64 KiB of an answer (the bootstrap file 256 KiB: IANA's was 71 KB on 2026-11-25, past
   64 KiB); the path holds the domain alone, nothing of the page or the run. Never while a run goes
   on (the guard blocks the extension's own requests outside a tab then, 3): the background says
   to ask again once it ended; a kept answer is shown even then. Answers kept a day per
   registrable domain in `storage.local` (at most 500), so asking again sends nothing. The test
   build points the bootstrap at a synthetic one (`tests/browser/extension.mjs`). **Why RDAP**:
   it is the registries' own structured protocol (ICANN requires it of gTLD registries and
   registrars since 2019, and it replaced WHOIS for them in January 2025), JSON served with CORS
   by the registry itself, found through IANA's bootstrap: no third-party lookup service, no
   key, no account, no list to bundle (14's licences), nothing but the domain sent. **Why on
   demand**: a lookup tells the registry that someone is curious about the domain, from the
   person's address; looking up every domain of every run would send the run's whole list out
   of the browser, which 14 avoids; asked per click, the person decides what leaves, and the
   bank's site is never told. **Firefox only, no extra request**: for a contacted https host,
   the organisation (`O=`) of its TLS certificate's subject, from `webRequest.getSecurityInfo`
   in a blocking `onHeadersReceived` of the guard's scopes (3), once a host, for connections the
   browser trusts (`secure` or `weak`; one it was told to accept says nothing): an OV or EV
   certificate names the company; the row says "Certificate issued to <O>". Kept in the run's
   record as the contacted host's `certificate`. Chrome has no such API, and says nothing.
   Plain English, the rows wrap at 340px and at 200% zoom, controls of 24px at least.
18. **Known blocked hosts** (Il Conto's ADR-1011, 2026-11-25; the pin at Il Conto's `main`,
   `5b3154a28`, which has ADR-1009 to 1011). A manifest's `known_blocked` (`{host, note}`)
   names hosts the institution's pages load that the adapter doesn't need. **They stay
   blocked**: the guard reads `hosts` only, and a manifest listing a host in both (the runtime's
   `readManifest`: the same host, or a wildcard covering one) is refused wherever one is read:
   a bundled adapter's at build, a local one's at review and install, a catalogue entry's when it
   is checked. The note, as the runtime's `knownNote` gives it (an exact entry's, else the
   closest wildcard's), is shown as written, as text, wherever blocked domains are listed: the
   background keeps it with the blocked host in the run's record (`note`, 14) and in the run's
   notice (10: "<host> (<note>): GET at ..."), so the popup, the side panel, the adapters page,
   the export page's Network section (17) and the Details page (15) show the note in the place
   of the fallback ("Not one of this adapter's domains; not in a known list"), the host's
   other rules too; the Details page has a "Known blocked hosts" section, each with its note,
   saying they stay blocked and listing them allows nothing ("It names none" otherwise); the
   approval of a local adapter and of a catalogue entry lists them the same way (and a local
   adapter's approval now says each host's own purpose, ADR-1009, as the catalogue's does).
   Changing them asks for no approval. The bundled adapters list none: a real bank's or store's
   extra domains are known only from the person's runs, never from a page captured here.
23. **PDF statements read by code** (the user's decision of 2026-11-27: "bring back the PDF
   support we already build for the other banks!! It was already code and not AI that reads
   the PDFs"). An adapter declaring the capability `pdf` (Il Conto's runtime gives it
   `ctx.pdf.read(file, { layout })`; without it there is no `ctx.pdf`) reads a file the run
   saved (`ctx.download` or `ctx.saveFile`) as `{pages: [{page, lines}]}` ('lines') or
   `{pages: [{page, rows: [{y, cells: [{x, end, text}]}]}]}` ('cells'). The runtime's `Host`
   asks the background (`pdf`, the file's id and the layout, runner/host.js), which checks
   again: the capability, a layout of the two, and a file of this run's (`run.files`, so never
   another run's or the person's), then reads it with the extension's own pdf.js in the
   background (Chrome's service worker runs pdf.js's worker in its thread, Firefox's
   background page a worker), through `runner/pdf.js`, the content scripts' `parse-pdf` code
   moved there, not copied. The layouts follow Il Conto's rules (ADR-1045), so every engine
   agrees: text items at most 1.5 points apart on a row one run, rows sorted by baseline
   rounded to whole points and then by left edge (an item joining the row whose first
   baseline is less than 3 points above its own), runs at most 1.5 points apart one cell;
   coordinates are PDF points from the page's top left, a row's `y` its first baseline, whole,
   a cell's `x` and `end` rounded to a tenth; spacing collapsed, a line a row's cells joined by
   single spaces. Il Conto's synthetic statement and its two answers
   (`docs/adapters/fixtures/pdf-read`, pinned) are what Node and both browsers are tested
   against. One difference is pdf.js's and can't be helped: it gives a gap between texts, and a
   string's run of spaces, as a blank item, which here is room (cells part at it), where Il
   Conto's reader bridges a gap with the space glyphs drawn in it. Limits: 200 pages, 32 MiB,
   600,000 characters, 20 s. A PDF that doesn't read, or has a scanned page (no text, a
   picture: there is no OCR), is answered with the runtime's code (`pdf_unreadable`: broken
   or a password; `pdf_too_large`: too many bytes, pages or characters; `pdf_scanned`;
   `pdf_failed`: too slow), for the adapter to fail that account with: it never fails
   the run; misuse (no capability, another layout, a file the run didn't save) is a refusal
   and fails it. The approval and the Details page say it as "reads the PDF statements this
   run saved; makes no request", and an update that adds it waits for approval. The content
   scripts' `parse-pdf` answers what it always did.

### Amendment, 2026-11-27: credentials, a failure in the page, known page writes, Export all's tab

Live runs of BIL and Eurorisparmio on the user's own sessions (2026-11-27) found three gaps;
these are the designer's calls, decided by the orchestrator, with Il Conto's ADR-1010 and
ADR-1011 amendments of the same day (the pin at Il Conto's branch with them, then its `main`).

19. **`ctx.fetch` and `ctx.download` take `credentials`**: `fetch()`'s own `include` (the
   default, as before), `same-origin` or `omit` (the runtime refuses anything else,
   `request_invalid`). The realm's Host passes the runtime's `HostRequest.credentials` on
   (`runner/host.js`), and the agent sends it as the page's `fetch()`'s (`runner/agent.js`'s
   `fetchAs`, for fetches and downloads; anything else is `include`). A bearer-token API that
   answers CORS without `Access-Control-Allow-Credentials` (BIL's) fails every request sent
   with the page's cookies ("Failed to fetch"); BIL's adapter sends its API requests and
   downloads with `omit`. It changes nothing the guard judges.
20. **A failure is said as what it was.** A request of the adapter's that fails is
   `request_blocked` only when the guard blocked it or a hop it was redirected to: by its tab,
   method and URL (`guard.js`'s `blockedFor`, a redirected request known by the URL it started
   as, `webRequest.onBeforeRedirect`), never any request blocked meanwhile (the page's beacon,
   its tracker), which before made a CORS refusal read as "a redirect to a host the manifest
   doesn't declare". Else the page's `fetch()` failed (the agent's `network`): "the request
   failed in the page (CORS or network)", answered to the adapter, failing nothing by itself.
21. **Known page writes** (Il Conto's ADR-1011 amendment): a manifest's `known_page_writes`
   (`{method, url, note}`, at most one `{name}` placeholder, never one of `writes`, refused by
   the runtime's `readManifest` wherever a manifest is read) names writes the institution's
   pages send on their own. **They stay blocked**, but a blocked write that is one (the
   runtime's `knownPageWrite` on the blocked request's method and URL, as `webRequest` gives it)
   doesn't fail the run (`write_blocked` comes only from another write, decision 10). The
   guard keeps the entry with the blocked request (`known`: its method, URL as written and
   note, never the request's own path); the notice lists it as "<host> (<note>): POST <url> at
   ...", and says "Some of it was writes <Adapter> knows the page sends on its own and doesn't
   need: they stay blocked, and didn't stop the run."; the run's record keeps each host's
   `known_writes` with counts, shown on its row in the popup, the side panel, the adapters page
   and Network ("... (2 times, stopped nothing)"), and a host with only known writes isn't
   counted "with a write". Details has a "Known page writes" section; the approvals of a local
   adapter and a catalogue entry list them. Changing them asks for no approval. BIL lists its
   monitoring beacon (`POST https://bilnet.lu.bil.com/rb_{id}`) and its page's payments search
   on its API host (`POST https://api.bilnet.lu.bil.com/ms/{service}/payments/search`: the
   service segment is an assumed shape, the API's paths being `/ms/<service>/...`);
   Eurorisparmio Previnet's pop-up and consent checks (eleven `POST`s under
   `/w-horizon-service-eurorisp-iscritto/rs/`), not its sign-in, which comes before a run.
22. **Export all copies an open tab of the source's site** (ADR-1005 decision 2, amended):
   before a source's run it looks for a tab of the person's on an `https` page of one of the
   source's hosts (one on its page's host first) and runs in a copy of it, as the popup's run
   copies its tab (`tabs.duplicate`, the tab's `sessionStorage` with it); only without one does
   it open a new tab at the source's page. A source whose sign-in lives in the tab's
   `sessionStorage` (BIL's oidc-client session) came back signed out in a fresh tab.

### Amendment, 2026-11-29: the live runs of 2026-11-29

The operator's live runs of 2026-11-29 (on the extension at `ada6b21`) found these; the
designer's calls, but decisions 26, 29 and 31, the user's.

24. **Each build is a version of its own, and its background runs only its own scripts**
   (decision 16, amended). Loading a rebuilt extension at the same path, Chrome kept the
   service worker's `importScripts` of the build before (the version stayed `1.0.0`), so the
   new pages talked to the old `runner/runs.js` and runs failed `op_unknown` (an op the old
   runner didn't know). The stamp now has a build number, how many commits the history holds
   (`git rev-list --count HEAD`; 0 without git; CI checks out the whole history), and both
   manifests' `version` is `<version>.<build>` (`1.0.0.214`; Chrome and Firefox take four
   numbers, each at most 65535 in Chrome), Chrome's `version_name` `<version>.<build>
   <commit> <date>` and the build line "Build <version>.<build> · <commit> · <date>". Each
   build also gets an id, a hash of every file of the build (`build-info.json`'s `id`), which
   the build writes into `background/background.js` (`globalThis.IlContoBuild`, `'unbuilt'`
   in the tree): Chrome's service worker loads every script with `?build=<id>`, so its
   imports are another build's URLs and never served from the one before, and the entry
   itself changes with every build, so the browser installs its worker again. The
   background answers its id (`build-id`); the sources page (the export page and the side
   panel) compares it with its own `build-info.json`'s and, when they differ or the
   background doesn't know `build-id` (a build before it), says "This page and the
   extension's background run different builds of the extension, so runs may fail: reload
   the extension to run the build you loaded." with "Reload the extension"
   (`runtime.reload()`), in English or French (the shared pages' language). The browser
   tests rebuild a loaded build in place: the page says it, and in Firefox the button brings
   the background up on the new build, its runner scripts with it (Chromium disables an
   extension loaded from the command line when it reloads, so there only the page closing is
   seen).
25. **An export never navigates a tab that is on the source's site** (decision 22, amended).
   It runs as the popup's run does, in a copy of that tab, the tab itself left as it is; of
   several, one on the source page's host first, then the one the person is on (`active`),
   then the one used last (`lastAccessed`). Only when no tab is on the source's hosts does it
   open the source's page in a new tab; another site's tab is never used. The code of
   `ada6b21` already copied the tab (22); the export that loaded BIL's source page and lost
   its OIDC session (kept in `sessionStorage`) was most likely the stale worker of 24, the
   same day, running an export of before 22, which opened the source's page in a fresh tab.
   The browser tests export a source whose session lives only in its tab's
   `sessionStorage`: the person's tab is still on its page, not loaded again, still signed
   in; with only another site's tab open, that tab is left alone.
26. **The page's own writes to the manifest's hosts stay blocked and stop nothing** (decision 10
   and 21, amended; the user's decision of 2026-11-29, their answer "Block, notify, keep the
   run", on Loblaw's page writing to its own hosts as it loads, which no adapter can avoid nor
   always declare). A blocked write to one of the manifest's hosts (decision 10's) that is not
   a request the background sent for the adapter (by its method and the URL it started as, a
   redirect's hops its own) is the page's: it stays blocked, the notice lists it with its
   method, host and path ("POST bank.example/__page/keepalive with a query") and says "The
   page's own writes to <hosts> stay blocked, and didn't stop the run.", and the run goes on,
   its data sent. What still fails the run: a write the runtime refused (`write_not_declared`
   and the runtime's other codes, its request never sent), a request of the adapter's own the
   guard blocked (`request_blocked`, decision 20; `write_blocked` if the guard's word came too
   late for it, naming the write), and anything else as before. Requests of the page's to
   other hosts are listed only, as before (decision 10). The adapter's page code
   (`page_script`, a local adapter's user script) sends as the page does, so the guard holds
   its writes as the page's: they stay blocked, and nothing leaves either way.
27. **Every blocked and refused write carries its method, host and path** (decisions 10 and
   14, amended; Fidelity's live `write_blocked` of 2026-11-29, "POST netbenefitsww.fidelity.com"
   with no path, which no one could name). The guard keeps, for each blocked write (a method but
   a read, or a read it judged one, on any host webRequest sees), the path it was blocked at
   and whether its URL had a query (`query`, never the query's values: they may hold tokens);
   the runtime's `refused` names a write's path and query too (withheld as its requests' paths
   are, Il Conto's fix/live-1129). The notice lists them; the run's record keeps them by host
   (`blocked_writes`: method, path, query, count and whether the runtime refused it, at most 50
   a host, the path checked, withheld and cut as a request's), and the network report Il Conto
   keeps has them (its `NetworkBlockedWrite`), which Network, the popup and the side panel
   show. Fidelity's adapter's own requests are all ones the guard lets through and the
   runtime takes (a test runs each against both, with its two writes' `{client}` of any shape,
   with a query or not); so the blocked POST, `write_blocked` and not `request_blocked`, was
   the page's own, which 26 lets the run past and this names.
28. **"On this site" in the side panel** (the user's request of 2026-11-29: "if I'm on the
   website I cannot run an export using the side panel"; since ADR-1041 the panel was the
   sources list and "Update all" only). At the panel's top (`runner/here-ui.js`), for the
   window's active tab: each bundled or installed adapter whose hosts hold its `https` page
   (`export-here-state`), by name, whether it is one of the person's sources, and its last
   run (its source's, else its last run's in this browser, in the shared pages' words), with
   **Export now** to Il Conto and/or files (chosen in the block, the shared words; Il Conto
   only once connected) and, for one that isn't a source, **Add as a source** (its page the
   tab's, so "Update all" exports it next time; the focus moves to its "Export now"). Export
   now (`export-here`) is an export of that one adapter on that tab, as the popup's run and
   decision 25 run it: never navigating it; a source's export carries on from its last days
   and moves them, one that isn't a source reads from as far back as the adapter goes and
   keeps nothing; its progress, files and Network are the panel's, as any export's. Off a
   supported site the block says so. Its words are in English and French; its buttons are
   buttons named for their adapter. The browser tests export a bank that isn't a source from
   its tab (which stays on its page, signed in), add it, and see a page off the site.

29. **The page's own files from the institution's domain are let through by rule** (decision 3,
   amended; the user's decision of 2026-11-29, their answer "Allow the bank's own domain by
   rule"). Loblaw's live export of 2026-11-29 (build 1.0.0.228) ended `signed_out` three
   times, "the page hasn't called its API yet", on a signed-in order-history page whose own
   calls to `api.pcexpress.ca` carried the bearer: in the run's tab the guard blocked every
   host the manifest doesn't declare, and the banner's single-page app loads its code from
   `assets.loblaws.ca` (150 scripts, 15 style sheets) and `assets-platform.loblaws.ca` (41
   scripts), its images from `assets.shop.loblaws.ca`; the run's notice listed those with
   `cdn.cookielaw.org` and `p11.techlab-cdn.com`. The page loaded again for the capture
   (ADR-1003 decision 8) never got its code, so it never called its API, and nothing was
   captured; the capture itself (its hosts, its tab, its headers, `extraHeaders`) was as
   it should be. Now, for every adapter, in both scopes and both browsers: a GET over `https`
   whose resource type is a script, a style sheet, an image (Firefox's `imageset` too) or a
   font, to any host whose registrable domain is one of the manifest's `institutions[].domain`'s,
   is allowed (a DNR rule at priority 3: `requestDomains`, `|https://`, the browser's own
   types among those; Firefox's `webRequest` checks let the same through). The registrable
   domain is the Public Suffix List's (tldts, MIT, bundled in `vendor/libs`, with its private
   section): an institution whose domain is a public suffix itself (`co.uk`, `github.io`)
   gives none, and a lookalike (`loblaws.ca.evil.example`) is another domain. Everything else
   stays as it was: a fetch, an XHR, a frame or a write to such a host is blocked (the write
   rule, decision 26's notice), and every other domain's files are, third parties'
   (`cdn.cookielaw.org`) included; the method-override and mutation rules (4) still apply.
   The run's domains show such a host as contacted, "The site's own files (loblaws.ca)" (the
   record's `own_domains`; the page's timing counts its files, by their initiator, where
   `webRequest` can't see the host, and the rest of that host's requests as blocked), and the
   notice lists it only for what stayed blocked; Il Conto's network report, whose `what` has
   no such kind, says the institution's own site. The Loblaw adapter also names what it
   didn't see, by name only: "no authorization header on its requests to api.pcexpress.ca,
   only x-apikey, ..." when it is signed out, and the declared headers the page's calls
   didn't carry in its log when it goes on without them. The browser tests serve Loblaw's
   synthetic app from `assets.loblaws.ca` (script, style sheet, font) and
   `assets.shop.loblaws.ca` (an image): on `main` the run ended `signed_out` in both
   browsers, as live; now it reads its receipts, while a script from `cdn.cookielaw.org`, a
   fetch to `assets.loblaws.ca` and a script from `loblaws.ca.evil.example` never reach the
   test sites and the notice names them. "Who owns it?" (17) still finds its domain as it did,
   without the list.
30. **A capture that never got its header says where the page's requests went** (decision 2 and
   ADR-1003 decision 8; the designer's call). The live retry of 2026-11-29 (build 1.0.0.231)
   still ended `signed_out`, "nor any of x-apikey, ...", while the operator's CDP watch saw no
   request in the person's tab during the run, and a `location.reload()` there sent the API
   its 12 signed GETs that the capture didn't see. Both watched the person's tab, which a run
   never touches: a run works in a copy of it (`tabs.duplicate`, decisions 22 and 25), its
   guard, its capture and the capture's reload on the copy's id, and the person's tab is
   left out of the guard. Decision 25 doesn't stop that reload: it is the copy's, as before.
   The browser tests now export Loblaw as live (Export all, the person's only Loblaw tab
   signed in on `/en/account/order-history`, the source's page, the app from
   `assets.loblaws.ca` signing its API call a while after the load): the copy loads again,
   its call is captured, the export ends complete and the person's tab is as it was, in both
   browsers. So what the live page does in the guarded copy is not yet known; the run now
   says it. When a header the adapter asked for never came, the run's log ends with the
   requests to the capture hosts from the run's tab (the copy) and from the site's workers
   (no tab, from the run page's origin: a site's service worker), each with the declared
   header names they carried: "0 from the run's tab (a copy of yours, loaded again), 12
   from the site's workers (authorization)". Names and counts only; a worker's values are
   never read or kept, since a site's worker serves all its tabs, the person's too. With the
   run's blocked domains (14) that tells a page that never called its API (a host it needs
   blocked) from one whose calls go through its worker, or without its headers.
   Since 2026-12-21 (the operator's Vanguard run, read in the person's own tab, decision 32,
   whose line still said "a copy of yours, loaded again") the line names the tab the run had:
   "your own tab, which the run read in without loading it again", "the run's tab (a copy
   of yours, loaded again)" or "the run's tab (a new one, opened on its start page)", and
   says the adapter's own requests are among the tab's (its fetches go from the tab, so the
   header names it sent itself are counted too).
   Since 2026-12-22 (the operator's Morgan Stanley 1.0.2 run: every API answered 200, yet the
   line warned that a header never came and named all three the manifest declares) the line
   names each header that never came with the path it was asked under, and warns only of a
   required one: "a header the adapter needs never came: authorization under /graphql",
   then the counts. A header the manifest names `optional` (Il Conto's ADR-1411: the site
   sends it to some of its APIs only) is a note: "Captured headers, a note: the page sent no
   employeeid under /rest/participant/, which the adapter marks optional: it went on
   without it.", without the counts. A header asked again and answered isn't missing.
31. **Third parties the site can't run without are allowed by the adapter** (decisions 3 and
   29, amended; the user's decision of 2026-11-29, through the operator: "about loblaws, why
   don't we simply allow these sites?"). Loblaw's run still ended `signed_out` with 29 in
   place: its app never called its API. The run's domains showed no API request and no
   service worker, and blocked `cdn.cookielaw.org` (OneTrust's consent banner),
   `p11.techlab-cdn.com` (a bot-defence vendor), `assets.shop.loblaws.ca` (the site's own
   domain, resource type `other`) and the page's POSTs to `www.loblaws.ca` (its own writes,
   26). The app waits for its bot check's and its consent banner's scripts before it calls its
   API. Now:
   - **The manifest's `third_parties`** (Il Conto's field: `{domain, purpose}`, the purpose in
     plain words) are the hosts outside the institutions' domains that the site can't run
     without, and each says what it may let the page fetch during a run, `may`: `["scripts"]`
     by default, `["scripts", "reads"]` (or `["reads"]`) when the site needs GET fetches or
     XHRs there. Its `domain` is matched exactly as written: `cdn.cookielaw.org` is that host
     alone (no subdomain, no parent, no lookalike); `*.x` its subdomains, only where `x` is a
     registrable domain itself (the Public Suffix List's, tldts, as in 29); never a public
     suffix (`github.io`, `*.co.uk`), and never one of the `known_blocked` hosts, which stay
     blocked. The extension refuses a manifest breaking these when it builds a bundled
     adapter, when the catalogue reads a pack, when a local adapter is reviewed or added, and
     when a run starts (`manifest_invalid`, before the guard).
   - **The guard** lets through, in both scopes and both browsers, a GET over `https` (the
     default port) to such a host of resource type `script`, and with `reads` of type
     `xmlhttprequest` (fetch and XHR): a DNR rule at priority 3 per third party (its host's
     read filter, `requestMethods: ["get"]`, those types), and the same in Firefox's
     `webRequest` checks. Anything else to it stays blocked by rule 1: a frame, a style sheet,
     a write (counted as a write in the notice, as one to a declared host is), a fetch without
     `reads`; the method-override and mutation rules (4) still apply, and the override headers
     come off a reader's requests. `ctx.fetch` still reaches only `hosts`: a third party is
     the page's, never the adapter's.
   - **The institution's own domains** (29, amended): GETs of resource type `other` and the
     page's GET fetches and XHRs from under their registrable domains pass too, never a write
     or a frame.
   - **Shown**: the run's domains say a third party the guard let something through from as
     "Allowed by the adapter: the site's bot check" (contacted), and what of it stayed blocked
     as "Allowed by the adapter: the site's bot check (its scripts only; the rest stays
     blocked)", in the popup, the side panel and the adapters page; the page's timing counts a
     third party's scripts, and its reads where it may, as contacted (as 29 its files), by the
     entries' initiators; Il Conto's network report says `third_party` with its purpose. The
     Details page lists them under "Third parties the site needs", each "Allowed by the
     adapter: <purpose>." with "Its scripts only." (or its reads), and the approvals of the
     adapters page and the catalogue say "Allowed by the adapter: <purpose>. During a run the
     page may load its scripts (GET only) from <host>; nothing else, no frame, no write."
   - **Approval**: each third party is approved as its host and what it may
     (`p11.techlab-cdn.com (scripts)`), with the domains (`approved.third_parties` of a local
     adapter): an update that adds one, or lets one do more (`scripts` to `scripts, reads`),
     waits for the person's approval as a new domain does, in the adapters page's update and
     the catalogue's (`widened(...).thirdParties`, "It lets the page load more from third
     parties: ..."); a reworded purpose asks for nothing.
   - **Loblaw** (1.0.2) declares `p11.techlab-cdn.com` ("the site's bot check") and
     `cdn.cookielaw.org` ("the site's consent banner"), scripts only.
   The browser tests (both browsers) serve Loblaw's synthetic app so that it calls its API only
   once its bot check's script has run: it boots and its call is captured; that host's fetch,
   its write and a frame from the consent banner's host never reach the sites, nor does a
   subdomain of a declared host, a lookalike (`p11.techlab-cdn.com.evil.example`) or an
   undeclared third party, and the popup and the Details page say what each allowed one is;
   with the guard on a tab for a manifest whose third party may read (the test driver's, as the
   pinned schema has no `may` yet), its GET fetch passes, a script host's doesn't, and neither
   takes a POST; a local adapter's update adding a third party is refused until approved.
   **Il Conto's side** (to carry it in a re-pin): its manifest schema's `ThirdParty` takes an
   optional `may` (`["scripts"]` by default; `"scripts"`, `"reads"`, each once, at least one),
   its `domain` an exact host or `*.<registrable domain>` (not only a registrable domain), with
   the public-suffix and `known_blocked` checks above; its Rust validator no longer requires a
   host of `hosts` on each third party nor that it be a registrable domain; its catalogue's
   widening and its own runners' guards follow the same rules. Until that re-pin the pinned
   runtime refuses `may` (an additional property): only scripts-only third parties, with an
   exact host or a wildcard it accepts, load today, and Il Conto's validator refuses Loblaw's
   two (not registrable domains, no host on them) were it uploaded there.
   *Amended the same day* (the operator's live retry on `ee24061`, build 1.0.0.233, Chrome for
   Testing; within the user's rule): with both third parties granted, the run's copy still saw
   `p11.techlab-cdn.com` and `cdn.cookielaw.org` script GETs fail `net::ERR_CONNECTION_REFUSED`
   (five times each, with five more refused and three aborted). That error isn't the guard's:
   the extension has no proxy or PAC layer (no `proxy` permission in either manifest, no proxy
   API in its code, held by a unit test), and a DNR or `webRequest` block fails a request with
   `net::ERR_BLOCKED_BY_CLIENT` (Firefox `NS_ERROR_ABORT`). A refused connection is the
   browser's own network setup's (a proxy or host rules it was started with): the guard's two
   layers, DNR and Firefox's `webRequest`, take their allow decision from the same functions
   (`thirdParties`, `partyTypes`, `partyRequest`), and the browser tests already send every
   request through a proxy (the sites' own, `--proxy-server` in Chromium), which answered the
   declared third parties' scripts. The same retry found the app's "Loading CSS chunk 9999
   failed": `fonts.googleapis.com`'s style sheet and `fonts.gstatic.com`'s fonts were blocked.
   So `may` also takes `"styles"` (GETs of style sheets, type `stylesheet`) and `"fonts"`
   (GETs of fonts, type `font`), on the same rules; its values are `scripts`, `styles`,
   `fonts` and `reads`, one or more, each once, `["scripts"]` by default. The page's timing
   counts a third party's style sheets by their `link` initiator and its fonts by `css`. The
   browser tests hold a style host (`styles`) and a font host (`fonts`) with the guard on a
   tab: the style sheet and the font it names come, the style host's script, the font host's
   style sheet and a fetch of its font don't. Loblaw would declare `fonts.googleapis.com`
   (`"may": ["styles"]`, "the site's fonts") and `fonts.gstatic.com` (`"may": ["fonts"]`,
   "the site's fonts"), not Google Tag Manager (its `dataLayer` errors are harmless), but
   `may` waits for the re-pin above: the pinned runtime refuses the manifest with it.
   *Amended again the same day* (the re-pin to Il Conto's main at `9c3db32cb`, which carries
   its side above and its ADR-0987 amendment of 2026-11-29): the pinned runtime takes `may`.
   **Loblaw** (1.0.5) declares `fonts.googleapis.com` (`"may": ["styles"]`) and
   `fonts.gstatic.com` (`"may": ["fonts"]`), "the site's fonts"; no Google Tag Manager. Il
   Conto's network report has the kind `own_files` (`{"kind": "own_files", "domain": ...}`)
   for a contacted host the guard let the page's own files come from (29), which the run's
   report sends where it sent `institution`; the shared lines say "The site's own files
   (<domain>)" and "Allowed by the adapter: <purpose>", which the card no longer repeats.
   **Refused by your network**: a request the guard let through that fails at the connection
   (`net::ERR_CONNECTION_REFUSED`, `ERR_NAME_NOT_RESOLVED`, `ERR_NAME_RESOLUTION_FAILED`,
   `ERR_ADDRESS_INVALID` and `ERR_ADDRESS_UNREACHABLE`, as a blocker's `0.0.0.0` answer gives,
   a proxy's `ERR_TUNNEL_CONNECTION_FAILED` or `ERR_PROXY_CONNECTION_FAILED`; Firefox's
   `NS_ERROR_CONNECTION_REFUSED`, `NS_ERROR_UNKNOWN_HOST`, `NS_ERROR_PROXY_CONNECTION_REFUSED`,
   `NS_ERROR_UNKNOWN_PROXY_HOST` and `NS_ERROR_PROXY_FORBIDDEN`; `guard.js`'s
   `NETWORK_ERRORS`) is the person's network's, not the guard's: the run keeps it apart
   (`network_refused`, by host, counted as the others) and its card shows it in a box of its
   own after the three, "Refused by your network (n)", each row "refused by your network" with
   what the domain is, and the count in the summary line; never contacted (the page's timing,
   which lists a refused request too, doesn't count it) nor blocked. Il Conto's report has no
   such kind: there a refused declared host stays not contacted, another is in no group. The
   extension hears of a request only where `webRequest` shows it one: a host it may reach (the
   manifest's hosts, granted). A third party's host it holds no permission for (Google's font
   hosts, the bot check) it doesn't hear of: such a refusal still shows nothing, or "contacted"
   by the page's timing. Hearing of those would take a host permission for each third party,
   not decided. The browser tests (both browsers) refuse a declared host's read and a third
   party's style sheet at the connection (Chromium at a closed port of the test computer,
   Firefox at the tests' proxy), both said refused by your network, the third party's script
   blocked as before; and Loblaw's app boots with its font host refusing.
   *AliExpress* (1.0.0, ADR-1004): its orders page's scripts come from `assets.alicdn.com`
   (its app and API client) and `assets.aliexpress-media.com` (the security SDK `lzd_sec`
   among them), declared as third parties, scripts only; its API host `acs.aliexpress.com`
   is one of its hosts, and the adapter asks the page's own client (`page_script`), never
   the API itself.

### Amendment, 2026-12-19: a run in the person's own tab, and only the run's tabs closed

The operator's report of 2026-12-19 (the user's Chrome, BMO 1.1.3, Export all from their
signed-in BMO tab): BMO's page in the run's copy said at once "Your session has timed out
(GBL/SESSION/001)", and the person's own BMO tab closed too. The designer's calls.

32. **An adapter may run in the person's own tab** (decisions 2, 22 and 25, amended). BMO's
   app keeps its DPoP-bound access token in the page's memory only (its adapter's own
   comment): a copy of the tab (`tabs.duplicate`) is a new document without it, and loading
   the copy again for the capture is another. A bundled adapter's folder may say
   `{"run_in": "own_tab"}` in `extension.json` (the extension's own file, read by
   `scripts/build-adapters.mjs` into `bundled.json`, left out of the catalogue's fixtures),
   until Il Conto's manifest can say it: its schema refuses any other field, so the
   field is Il Conto's to add (`run_in`, `copy` by default). Then a run from a tab of the
   person's (the popup's, Export all's, a sign-in tab's try) runs in that tab:
   - **the guard holds it** from before the agent goes in until the run ends (its tab
     rules on the tab's id; the institution's pages' other tabs, popups and workers held
     by the initiator rules as before), and only then goes;
   - **it is never loaded again nor navigated**: the capture waits for the page's own next
     call (60 s, `OWN_TAB_WAIT_MS`, against 15 s in a copy that loads again; listening before
     the banner shows, and counted down in it once late, decision 39), and an
     adapter declaring `navigate` can't say `own_tab` (the build refuses it);
   - **the person sees it**: the sign-in banner's strip (`runner/sign-in-banner.js`, with
     words only, no button) at the top of the tab, "Il Conto is reading <name> in this
     tab, with your session. Keep it open until the run ends. If nothing happens, open one
     of your accounts here.", gone when the run ends;
   - **the person may leave or close it**: closing it ends the run (`the tab closed`), the
     site sending it off the adapter's hosts ends it signed out, saying where, a load of
     the page fails the step it met, as in a copy; each ends with the guard taken off;
   - **it is never closed**, nor what the person opens from it (theirs, held by the guard
     meanwhile). What the run's own page code leaves in the page lives on with the page:
     so only bundled adapters (reviewed here) may say it; a check run, a synthetic one and
     a scheduled one still run in a tab of their own.
   BMO (1.1.4) says it. A copy stays the default: the person's tab untouched is what
   decisions 2 and 25 protect, for every site whose session survives a copy.
33. **A run closes only tabs it opened** (decision 2, amended). The tabs open when the run
   starts (the person's among them) are kept, and the run's release closes only its copy and
   the tabs opened from it that aren't among them, whatever the browser says of a tab's
   opener or answers for the copy's id. Reading the code of 1.0.9, no path closed a tab
   but the run's copy and the tabs whose `openerTabId` was the copy's, all created after
   the run started. So the likeliest cause of the closed tab is BMO's page (a hypothesis,
   not seen): its session ended by the copy, the person's BMO tab hears it and closes
   itself, as a page its own site's script opened may. Running in the person's tab (32) no longer makes the second tab that
   ends it. The browser tests run a synthetic bank that keeps its token in memory and ends
   the session in every tab when a second one of it loads: in a copy the run ends signed
   out and only the copy and the popup its page opened close; in the person's tab it reads,
   with the banner there meanwhile, the tab still open, signed in and never loaded again; a
   run there that fails, or that a pause stops while it waits, leaves it open.
34. **The page's own read POSTs are declared as writes** (decisions 10, 21 and 26; the
   operator's notice of 2026-12-19). BMO's notice listed, as the page's own writes the guard
   held, `POST /api/cdb/customer-product-and-service-directory/mysummary/getMySummary` and
   `POST /api/cdb/correspondence/message/getCount` on `www1.bmo.com`: reads its app sends
   through POSTs, without which it ends the session (GBL/SESSION/001). Three ways were
   weighed. `known_page_writes` (21) keeps them blocked: no help. A new list of the page's
   read POSTs would say what `writes` already says ("a non-GET request that is a read", in
   Il Conto's schema), and needs Il Conto's schema. So they go in the adapter's `writes`:
   each one exact URL on one of its hosts, held to Il Conto's read-only rules wherever a
   manifest is read, shown with the others at approval and in Details, and an update adding
   one asks again; everything else that writes stays blocked, the page's own too. The adapter
   never sends them itself. BMO 1.1.4 declares both. The browser tests' synthetic BMO ends its
   session (its key gone) when either is refused, and reads; the synthetic Session Bank, in
   the person's tab, ends it when its summary POST is refused, as an adapter not declaring it
   shows (signed out, the POST in the notice's page writes), and reads where it is declared.

### Amendment, 2026-12-19: TD EasyWeb, Morgan Stanley and Costco, and partial runs

The operator's findings from the user's retest (TD EasyWeb 1.2.1, Morgan Stanley at Work 1.0.1,
Costco 1.0.3): in the run's copy of the tab, each site's app lost its session. The designer's
calls, by decisions 32 and 34.

35. **Each site by what its app does in a copy.**
   - **TD EasyWeb (1.2.2) runs in the person's own tab.** In a copy, EasyWeb's page loads again
     and POSTs `/ms/uainq/v1/accounts/sendnotification`: by its name and use it asks TD to send a
     notification, which is no read, so it is never declared a write (34 is for reads only).
     Refused, TD said "We're sorry. Due to technical issues..." and the run's requests failed. In
     the person's tab the app sent it before the run and nothing loads again. It is a known page
     write (21): sent during a run, it stays blocked and stops nothing.
   - **Morgan Stanley at Work (1.0.2) declares its page's token exchange**,
     `POST /rest/participant/v2/auth/tokens`, as a write: a token exchange is a read in Il
     Conto's rules (its schema's "a token refresh"), and changes nothing of the person's. Refused,
     the app never made its API calls, so no header came and the run ended signed out. It keeps
     running in a copy, which loads the page again for the capture (the app's calls then carry
     the headers at once, where the person's own tab would wait for their next click).
   - **Costco (1.0.4) runs in the person's own tab.** In a copy, Costco's app sent the copy to its
     home page and its `idToken` was gone within a second (signed out), the person's tab then
     holding a newly issued token. The adapter only reads the token from the page's storage and
     calls Costco's API, so it needs nothing a copy gives.
   The browser tests' synthetic TD ends its session when its notification is refused, the
   synthetic Morgan Stanley calls nothing until its token exchange passes, and the synthetic
   Costco signs out a second tab of it as it loads; each is run as before its fix (its code under
   a test id, in a copy, or without the write: `variants` in `tests/browser/extension.mjs`) and
   as fixed.
36. **A partial run says so, with each account's problem and fix** (the user's retest of
   2026-12-19: TD's run ended partial, its card and statements not read, and the user saw
   "done", guessing the card was missing). Export all's line of a partial run says in sight
   "Done, except: <account>: <what its site script said>" (each account by the name the run
   read for it, "one of your accounts" without one, never its id), the pinned bar counts it as
   partial, not done, and names it so once the export ended; the run's record keeps each
   account it didn't read (`outcome.accounts`: its name and what was said, never its id nor a
   value), shown on its card ("Partial: <account>: <...>"). Sending a partial run to Il Conto
   as partial waits for Il Conto's route for a run's outcome, whose fields aren't settled yet.

### Amendment, 2026-12-19: ING Australia and Vanguard Australia

The operator's findings from the user's retest (ING Australia 1.0.1, Vanguard Australia 1.0.1):
both ended signed out in the run's copy of the person's signed-in tab. The designer's calls, by
decisions 32 and 35.

37. **ING and Vanguard run in the person's own tab.**
   - **ING Australia (1.0.2).** The copy of `www.ing.com.au/securebanking/` showed ING's sign-in
     and the run ended "the ING page holds no session", while the person's tab held
     `ing-globals`, its client token and `ing-key-store`. The adapter reads the token from the
     page's live components (`ing-globals.client.token`, else the `X-AuthToken` field) and signs
     with the key store: both exist only in the page's memory, so a copy, a new document, always
     starts signed out. The guard also blocked the copy's own POSTs `GetPublicToggleFeatures`
     and `LoggingProxy Log`: a signed-out page starting, which the person's tab, its app long
     loaded, doesn't send during a run. They aren't declared as writes (34 is for reads a run
     needs; neither is).
   - **Vanguard Australia (1.0.2).** The copy loaded `.../vanguardonline/implicit/callback`
     (Okta's implicit-flow callback) three times, Okta's client warning that "a saved auth
     transaction exists in storage", then went to `identity.vanguard.com.au`, Okta's host, which
     the guard blocked (not one of its hosts): the single-page app, started again in the copy,
     renews its tokens with a round trip there. Two ways were weighed. Letting the run's tab
     reach the identity host as a host "for the sign-in only, nothing read" has no form today: a
     manifest's hosts are the adapter's own (`ctx.fetch` reaches them), and a third party (31) is
     scripts or reads, never a page or a frame, so it would take a new kind of host in Il
     Conto's schema and the guard. The adapter needs no reload: its headers come from the app's
     next call (`capture_header`, 60 s in the person's tab, the strip saying "If nothing
     happens, open one of your accounts here"). So it runs in the person's tab, where the app
     already holds its tokens; the adapter never reaches the identity host either way.
   The browser tests (`tests/browser/bundled-x3b.e2e.mjs`, both browsers) serve a synthetic ING
   whose session is in the first document's memory only (a copy starts at its sign-in and POSTs
   its toggles) and a synthetic Vanguard whose app, in a copy, renews through Okta's host
   (served by the tests' proxy, so only the guard stops it); each is run as before its fix (its
   code under a test id, in a copy: `variants`), signed out, nothing read, Okta's host never
   reached (Chrome saying the site sent the copy there; Firefox, whose `webRequest` doesn't hear
   of a host the extension may not reach, that no sign-in came), and as fixed, reading what its
   harness reads.
   *Known limit*: Okta's client in the person's tab may renew its tokens on its own (a frame to
   `identity.vanguard.com.au`) while a run holds the tab; the guard blocks it until the run
   ends, so a run near the tokens' expiry may end signed out, and the person's next click
   renews them.

### Amendment, 2026-12-19: Canada Life benefits

The extension's spec `docs/superpowers/specs/2026-12-19-canada-life-claims.md`, accepted by the
user on 2026-12-19, and Il Conto's ADR-1393 (`claims`). The designer's call, by decisions 32
and 35.

38. **Canada Life benefits (1.0.0) runs in the person's own tab.** Its claims are a
   Salesforce Experience Cloud site of their own under `/identity/s/`, whose Aura app keeps
   `aura.token` and `aura.context` in the page's memory, read by page code from the app's next
   request to `/identity/s/sfsites/aura` (the retirement site's `/s/` has its own, so only
   requests to that path count). A copy would load the whole app again under the guard: its
   start sends Apex and framework actions nobody captured, which Firefox's guard blocks (a
   narrowed write, ADR-1009), and an Aura app that loses actions as it starts may answer
   `clientOutOfSync` and reload, as BMO's and Costco's apps ended their sessions in a copy.
   The adapter needs nothing a copy gives (no `navigate`, no reload: the session comes from
   the app's next call, 60 s in the person's tab, the strip saying to open one of their
   accounts there). The capture was of the person's own tab; whether a copy keeps the
   session is unknown, so the safer way is taken. The write is narrowed to the controller's
   three reads (`getPoliciesDetails`, `getProcesseedClaimList`, `getInProgressClaimList`,
   empty namespace or none) and the framework's route check the retirement site's app sends
   (`validateRoute`, decision 34's kind: the page's own read, so the person can move about the
   site while a run holds the tab); the claim statements and the page's own writes stay
   blocked. The retirement adapter (1.1.2) keeps running in a copy.

### Amendment, 2026-12-21: a run in the person's own tab whose page sends nothing yet

The operator's run of 2026-12-21 (BMO 1.1.4, extension 1.0.10.1, in the person's own tab): it
ended signed out, "BMO's page sent no session yet", the capture having seen no request in its
60 s, though the person clicked BMO's own "Accounts" (a route change calling BMO's API) about
6 s in. Export all then waited for a sign-in (ADR-1351) in a second BMO tab it opened, and BMO
ended the session in the person's tab (`/banking/digital/error/system`): the second tab that
decision 32 is there to avoid. The designer's calls, by decisions 30 and 32.

39. **The capture listens first, the banner counts down, and nothing loads again.**
   - **The capture before the banner.** The capture used to start after the banner, and the
     guard and banner take seconds to go on: a click as soon as the strip shows could come
     before anything listened. In the person's tab it now starts right after the guard holds
     the tab, before the banner shows. Whether the operator's click came before the capture
     listened is not known (a hypothesis); the browser tests show a click the moment the strip
     shows is captured, by `fetch` and by XHR, on a route change with no load.
   - **The banner asks, with the seconds left.** A header the run asks for that the capture
     doesn't hold yet (`OWN_TAB_LATE_MS`, 0: one it holds answers first): the strip says "Open any account in this
     tab now: Il Conto is waiting for <name>'s page to send your session.", with the seconds
     left in the capture's wait (`deadline()`), told again each second in place (not read out
     each time), and the run's own words again once no header waits. The run's log says so.
   - **Never loaded again.** Loading the person's tab again, once, was weighed (the user's
     first call) and left out: BMO's token lives in the page's memory only (32), so a new
     document of the tab has none, and a site that tells a second tab by its sessionStorage
     (which a reload keeps exactly as a copy gets it) can't tell a reload from one. The
     synthetic Session Bank's check is that kind, and ends the session on a reload.
   - **"Nothing came" isn't "signed out".** A run there that ends signed out while a header it
     asked for never came, with no request to the capture hosts from the tab or the site's
     workers, and its tab not on the adapter's `sign_in_url` (its origin, under its path),
     fails instead, saying "<name>'s page sent nothing while Il Conto waited: open any account
     in your <name> tab, then run again." (`run_no_session`): no sign-in wait for it.
   - **Export all's sign-in wait stays in that tab.** A source that ran in the person's own tab
     (the report's `own_tab`, the tab's id) and ended signed out waits on that tab and opens
     none; its strip says "Sign in to <name> in this tab (<n> of <total>)", "Sign in" on its
     line brings that tab to the front, and the tab's next page of the adapter's hosts tries
     again there, as a sign-in tab's does (ADR-1351).
   The browser tests (`tests/browser/own-tab-capture.e2e.mjs`, both browsers) serve a synthetic
   single-page bank whose app calls its API only on a route change: run in the person's tab,
   a click the moment the strip shows is read; a late one after the countdown is read, the page
   never loaded again; signed out, Export all opens no tab, waits on the person's, and reads
   from it once they signed in there.

### Amendment, 2026-12-23: Bitstamp

The operator's run of 2026-12-23 (Bitstamp 1.2.1, extension 1.0.13): in the run's own tab the
first window of the card history answered, then Bitstamp sent the next one to
`/security/request-token/`, asking for no code; the guard held the page's own CSP reports and
interaction telemetry meanwhile. The same calls (same headers, no risk token) from the
person's tab, outside a run, answered six windows in a row. The coordinator's calls, on the
user's standing rule not to work around sites' automation checks.

40. **Bitstamp (1.2.2) runs in the person's own tab** (32), with the session they have open
   there, and no longer navigates (its `navigate` is gone: it opened the Transaction History
   page, then the security page a call landed on). The windows go one after the other, with no
   pause added. The page's telemetry and CSP reports stay blocked, and no Castle or other risk
   token is taken or sent. A window that still lands on the security page is told by what it
   answered: a form asking for a code is Bitstamp's step-up; without one the run keeps the
   export and says "Bitstamp's security check stopped the card history read. Open your Bitstamp
   transaction history yourself, then run it again from that tab."

### Amendment, 2026-12-24: what the extension adds to ctx; Bitstamp paced

The operator's Bitstamp 1.2.4 run of 2026-12-24 (in the person's own tab, 40): its 37 card
history windows, asked back to back within a few seconds, each answered 200 from a redirect to
`/security/request-token/` (whose page script POSTs
`/api-internal/security/me/request-token/verify/`, which the guard held, as it should); asked
two seconds apart, all 37 answered. Its balances also need a tolerance that only every row the
source ever delivered can say (Il Conto's ADR-1005 decision 15 and BalanceRecord `tolerance`,
in parallel), and an adapter keeps nothing between runs. Il Conto's runtime gives an adapter
no timer and no state: the coordinator's call, the extension adds them until it does.

41. **`ctx.extension`: a pause, and what an adapter keeps for its source.** The realm
   (`runner/realm.js`) adds to a bundled adapter's and a recipe's ctx, beside Il Conto's:
   - `wait(ms)`: a promise resolved after `ms` (0 to 60 s), on the realm's own timer, taken
     before the adapter's file loads (its scope still has no timer). The run's 10 minutes
     include it.
   - `kept`: what the adapter kept for its source after its last export to Il Conto, frozen
     JSON, or undefined (a first export, one after "Export everything again", a run for files
     alone, a check or synthetic run).
   - `keep(value)`: JSON of at most 16 KiB (`KEPT_CHARS`, refused `output_invalid` beyond),
     never holding a token the adapter read (refused in the realm, as an output would be). The
     background holds the last one with the run's report (`kept`), and Export all keeps it on
     the source beside `delivered` once Il Conto took a complete run of it (ADR-1005
     decision 15), or a partial one whose adapter kept `resumes`, the part it reads again
     (ADR-1005 decision 16, 2026-12-24), so it says what Il Conto has; "Export everything
     again" drops it. It stays in the browser: never sent to Il Conto, nor in the run's report
     to it.
   - `cached` and `cache(value)` (amended 2026-12-27, for Loblaw 1.0.13, ADR-1003 "Loblaw's
     barcodes"): the same checks and bound (JSON, at most `KEPT_CHARS`, no token the adapter
     read), for what the adapter keeps of its site's own answers rather than of what Il Conto
     has. Export all keeps the run's last one on the source (`cached`) as the run ends, however
     it ended and whether or not Il Conto took it, gives it to every run of the source, and
     keeps it through "Export everything again"; removing the source removes it. Like `kept`
     it stays in the browser.
   - `takes` (amended 2026-12-27, for Amazon 1.7.0, ADR-1003 "Amazon's own documents"): for
     a run whose data goes to Il Conto (alone or with files), the capabilities its Il Conto's
     `GET /api/v1/version` lists that an adapter reads more for (`RUN_TAKES` in
     `runner/export-all.js`: `receipts.store_document` only), frozen; undefined otherwise (a
     run for files alone, by hand, a check or synthetic run, an Il Conto listing none of
     them). Asked by Export all before the run, as the guard holds the extension's own
     requests during it. An adapter reads nothing for a field its Il Conto would drop, and
     the export still drops such a field for a server that doesn't list it.
   - `stay(url)` (amended 2026-12-28, for Amazon 1.7.1, ADR-1003 "Amazon's own documents"):
     the adapter's next GET of `url` through `ctx.fetch` (once, by its URL as the runtime
     writes it) is sent with `stay`. When the guard blocks it at a hop it was redirected to,
     on a host other than its own that the manifest doesn't declare, that request alone fails,
     coded `redirected_away` with the hop's `host` (never its path or query), and the run goes
     on; any other block of it, and every request without `stay`, still fails the run
     (`request_blocked`). The guard and its rules are unchanged: the hop is blocked, recorded
     and listed in the run's network report as before (`blockedHost` says where). The pinned
     runtime's `ctx.fetch` takes no `redirect` option, and a page's `redirect: 'manual'`
     would say nothing of the target (an opaque redirect), so the guard's own record is the
     one that knows the host.
   - `startedOn` (amended 2026-12-31, for TD EasyWeb 1.3.3): the page the run started on, its
     `{host, path}` only (never its query or fragment, which may carry a session's token),
     frozen; undefined from a runner that doesn't say. The person's tab's URL for a run by
     hand, the URL a scheduled run opens. For a site whose calls answer differently by the app
     its tab is in: TD's `/waw/api/` from NorthStar's pages breaks the card's session.
   A local adapter's code (in the tab) has none of it; Il Conto's harness and apps have none
   either, so an adapter uses it only when present and says what it does without. When Il
   Conto's runtime gives these, the adapters move to its API and this goes.
42. **Bitstamp (1.2.5) reads its card history two seconds a window** (`ctx.extension.wait`),
   one window at a time; its security page's verify POST isn't declared (no `writes`, no
   `known_page_writes`) and stays blocked. Since 1.2.6 (2026-12-24) a read further back than
   one window is one request with no range (the whole history, oldest first, 1000 rows at
   most), then windows from its last row's day only when it gave 1000: Bitstamp's security
   page budgets some 40 history requests whatever the pace, and 37 windows were nearly all of
   it. A window still landing there stops the walk:
   "Bitstamp's security check holds back the card history until its Transaction History has
   loaded in this tab: press Open Transaction History, or open it in this tab, and the export
   then carries on" (reworded 2026-12-25, ADR-1005 decision 17). The run's first request is a
   GET of the Transaction History page (`/account/transactions/`, the export's own page, as a
   browser asks for it; the tab is still never navigated, 32), then Bitstamp's strong
   authentication status when it reads more than 90 days back, then the reads. A page where
   the export's CSV or data was expected (its site check's, Imperva's) stops the run, never
   saying to sign in; nothing of the check is run, fetched or answered, and nothing is retried.
   Since 1.2.7 the page's own GET answering the check's script page stops the run there,
   before any read, and every site check's stop names Transaction History, so the extension
   waits for it with "Open Transaction History" (ADR-1005 decision 17, amended later on
   2026-12-25).

### Amendment, 2026-12-31: the person's own tab opens the site's pages when the site needs them

The user's request (through the operator, 2026-12-31): "Why can't the script just open the
page as needed?" TD EasyWeb 1.2.9 ended partial when EasyWeb's older pages hadn't opened a
card's session or the eStatements' (`NO_CARD_SESSION`, `NO_STATEMENTS`, asking the person to
click), and the Canada Life adapters ended asking the person to open a page when theirs sent
nothing. The operator traced what a click on a card does in EasyWeb (names and paths only):
NorthStar's `GET /waw/ezw/servlet/TransferInFromNorthStarServlet?ezwTargetRoute=<route>
[&accountIdentifier=<id>]`, a navigation, which EasyWeb takes on by itself; the same with the
eStatements' route opens Statements & Documents; after either the tab is on
`/waw/webui/acct/`, the `/ms/` API still answers, and nothing loads NorthStar again. The
coordinator's calls. The operator's second trace the same day (names, paths and statuses
only) gave the chain exactly: the entry (200), `GET /waw/ezw/blank.jsp` (200), the route's
page (`AccountDetailsServlet`, or `EStatementAccountRepositoryServlet` for the eStatements,
200), the first three pages moving on by themselves (script or meta, no HTTP redirect), then
that page's form `POST /waw/api/ssologin` (301 to `/waw/webui/acct/`) and the WAW app there
(200), whose card route also POSTs `/ms/clty/v1/summary/card` (an XHR) as it loads. Going
back to Accounts Overview sends `POST /waw/api/common/transferout` and
`POST /ms/uainq/v1/accounts/sendnotification` (35's notification): the tab stays where the
chain ends.

43. **An adapter in the person's own tab may open its site's pages there** (32, amended;
   Il Conto's ADR-1228). Decision 32 kept the person's tab from ever being navigated, and the
   build refused `navigate` with `own_tab`. Now an adapter may say both: its
   `ctx.page.navigate` takes the person's own tab to a page of its hosts, one at a time, as a
   person opens them, under the same guard and checks as in a copy (a GET of a declared
   host, the browser's own navigation, its status kept, the network report's `navigation`).
   It opens a page only when the site needs it first, never to get past a bot or robot check,
   and logs one line for each ("opened the card's page in EasyWeb to read it"). It asks the
   person only for what needs them (a sign-in, a code, a check). A page that lands off its
   hosts ends the run signed out, as a copy's does. The tab is left where the run ends: the
   person's own page went when it navigated, so going back would load the site again (for TD,
   NorthStar and its notification, 35). The run's strip is put on each page it opens. Where
   the runner opens no pages (Il Conto's harness and apps, which give no `ctx.extension`), the
   adapter says what to open, as before.
   - **A page that sends the tab on as it loads** (TD's chain: a redirect, a form its script
     submits) is followed: the extension's `navigateTab` answers once a document stayed loaded
     `NAVIGATION_SETTLE_MS` (1 s) without the tab starting to load again, with the last
     document's status and headers and where it landed. Every page opened waits that second.
     A document's response headers can reach the extension after its `complete` (Firefox, on
     EasyWeb's redirect to its accounts app): they start the second again, they don't end it.
   - **TD EasyWeb (1.3.0, 1.3.1)** reads the bank accounts from `/ms/` first; for a card
     whose first cycle is refused it opens NorthStar's entry with the card's route and its
     `accountIdentifier`, waits for the WAW app (2 s more when the page stopped before it),
     and asks the cycle again, one card at a time; when the eStatements' account list is
     refused (401, 403) it opens the eStatements' route, then asks again. Only the entry is the
     adapter's; EasyWeb does the rest. Since 1.3.1 the `accountIdentifier` comes only from
     `GET /ms/uainq/v1/accounts/summary` (200; there every account with one also has its
     `accountKey`, 8 of 8), matched by `accountKey`: Accounts Overview never asks
     `/ms/uainq/v1/accounts/list` for it (the adapter still reads its accounts there, with the
     app's headers; a bare GET of it answered 400). The chain's `POST /waw/api/ssologin` is
     the page's own session handoff between EasyWeb's apps, and the WAW app's
     `POST /ms/clty/v1/summary/card` (1.3.1) its card's summary: neither changes anything of
     the person's, so both are declared as writes (34's kind, as Morgan Stanley's token
     exchange, 35), never sent by the adapter. `sendnotification` stays a known page write.
     The adapter never opens NorthStar's pages (`OCATransferInServlet`,
     `FinancialSummaryServlet`, `/ui/ew/fs`): no way back to Accounts Overview.
     Since 1.3.2 it waits for the WAW app to start: the operator's retest of 1.0.36 saw the
     session open only once the app's own start (`init/global`, `initialize`, `accountlist`,
     the card's `details`) had answered, 1 to 3 s after `/waw/webui/acct/` loaded, and the
     cycle asked before that refused with 400. The runner can't watch the page's requests,
     so after a page it asks again while refused (400, 401, 403), its pauses doubling from
     0.25 s to 4 s, half a minute in all, then says what to do; the eStatements' account list
     the same, and a 400 there opens their page too.
     Since 1.3.3 a run started on a NorthStar page (`/ui/ew/...`), or on a page the runner
     doesn't name (`ctx.extension.startedOn`, 41), asks nothing of `/waw/api/` before it opened
     a page: it opens the card's page first, then reads (the eStatements' page the same, when
     no card took the tab into the WAW app). The operator's retest of 1.3.2 (2026-12-31): from
     Accounts Overview the adapter's first cycle answered 403 (no WAW session), and once the
     card's page had opened, the WAW app's own call for the card's history answered 400 too,
     and the adapter's 13 asks over 45 s; from `/waw/webui/acct/` (its early call 400) the run
     read the card, as a click from Accounts Overview did. That the early call breaks the
     card's session is a strong hypothesis, not proven. From a `/waw/` page each call is asked
     first, as before. And it asks again after a page for about 6 s only (pauses of 0.25, 0.5,
     1, 2 and 2 s): the app's start ended within 3.4 s of the page in the traces, so a call
     still refused past twice that is refused, and the run says so at once ("EasyWeb refused
     the card's history: open the card in EasyWeb, then run again"). The adapter can't watch
     the app's calls; its own pauses are what it can count.
     Since 1.3.4 (amended 2027-01-01) it waits 4 s after a card's page before its first ask,
     past the app's own call for the card's history (at most 3.4 s in the traces), then asks
     as before; still refused, it opens the card's page once more (said in the log), waits and
     asks the same way, and only then says what to do: two pages per card and run at most. The
     operator's trace of 1.3.3, the first run after a sign-in: its first ask after the page
     came before the app's `accountlist` and the card's `details` and was refused (400), then
     the app's own call and every ask after it; the next run, started on TD's error page,
     opened the page again and read the card. It still never reads the app's own calls.
   - **Canada Life (1.2.0, in a copy)**, when no Aura request came within its 15 s, opens the
     portfolio (`/s/savings/your-portfolio`, its `sign_in_url`), whose app sends its requests
     as it loads, and reads the session from them. The operator's trace (2026-12-31): as it
     loads it POSTs `/s/sfsites/aura` with `MclawGetSavingsPortfolioController.getSavingsPortfolio`,
     `MclawSavingsController.getMember` and others; since 1.2.1 those two are in the write's
     `aura_actions` (the page's reads, never sent by the adapter), so Firefox's guard lets them
     through.
   - **Canada Life benefits (1.1.0, 1.1.1)** waits 3 s for the tab's own request, then opens
     the claim history, whose load sends its calls, 15 s; only then does it ask the person
     ("Press Next page...", 40 s). 1.1.0 opened `/identity/s/claims-history`, a guess from
     the claims app's `aura.pageURI`; the operator's trace gave the page,
     `/identity/s/benefits/claim-history` (1.1.1), which POSTs `/identity/s/sfsites/aura` with
     `MclawClaimHistoryController.getUserFlag`, `getPoliciesDetails`,
     `getProcesseedClaimList` and others (`/s/benefits/claim-history` is another site's,
     calling `/s/sfsites/aura`). getUserFlag is in its `aura_actions` since 1.1.1, the page's
     read alone.
   - **Signed out, both Canada Life adapters**: the signed-out landing is
     `www.canadalife.com/sign-in.html` (the operator's trace), and the sign-in Canada Life's
     Auth0 page on `secureme.canadalife.com` (1.1.2's sweep). Neither host is one of theirs
     (`my.canadalife.com` only), so a page landing on either ends the run signed out, and no
     page the adapters read is on them.
   The browser tests' synthetic TD refuses its card and eStatements calls until the run's tab
   opened their pages, and its pages send the tab on to the WAW app by themselves, hop by hop
   as the trace has them, each status checked; the synthetic Canada Life portfolio and claim
   history send the traced calls as they load.


## Alternatives considered
## Alternatives considered

- **The content script's isolated world for bundled adapters and recipes** (call 17's): see 4.
- **Chrome's `debugger` API for a full guard**: excluded by Decision 2.
- **A copy of the runtime's TypeScript sources, built in the extension**: the built bundle is
  what runs, and pinning it with its Il Conto commit and digests keeps the extension's build
  free of Il Conto's toolchain; the sync check rebuilds it.
- **Running a local adapter's runtime in its user-script world**: Chrome allows it, Firefox's
  user script can't be locked (its DOM constructors are the page's), which would leave the
  runtime's checks in reach of the code; and two places for the runtime.
- **Firefox's MV3 `userScripts` (an optional permission)**: the Firefox build is MV2, whose
  persistent background the existing adapters' header capture relies on; moving it is a
  separate change.
- **`webRequest` for hosts in Firefox**: it sees only hosts the extension may reach, so an
  undeclared host would pass it; DNR blocks without host permissions.
- **Syntax highlighting of an adapter's code (15)**: no highlighting library is a dependency,
  and plain text with line numbers shows the code as it is.
- **Keeping the manifests at the root and making the root fail some other way (16)**: a
  loadable root runs whatever is there, half-built; no manifest is the browsers' own refusal.
  A stamp in the manifest only (16) would be Chrome's alone, and a page can't show it in
  Firefox.
- **WHOIS for who owns a domain (17)**: port 43, which an extension can't open; its web
  gateways are third parties, each its own format. **A lookup service (rdap.org's redirector,
  a registrar's API)**: a third party learns each domain asked; IANA's bootstrap names the
  registry itself. **Looking every domain up as the run goes**: sends the run's list out of the
  browser (14); asked on a click instead.
- **A bundled tracker list for what each domain is (14)**: the maintained ones are
  CC BY-NC-SA 4.0 or derived from one; an online lookup would send the run's domains out of
  the browser.

## Consequences

- An adapter in the extension gives what Il Conto's harness gives: the browser tests run Il
  Conto's three examples (bundled, and as local adapters) and its 63 recipe conformance runs in
  Chromium and Firefox and compare them with Il Conto's expectations, on pages served with a
  strict policy (`script-src 'self'`).
- The guard is tested at the network layer in both browsers (`tests/browser/guard.e2e.mjs`):
  page code sending an undeclared host or POST past `ctx`, a `_method` or a mutation in the
  URL (however encoded) reaches no site, an override header arrives without the header, a
  GraphQL mutation to a declared write reaches none in Firefox; a shared worker's requests, a
  popup, a frame and the tab's own navigation off the bank are blocked; hosts the extension
  may not reach are blocked and named; the run's tab and its popup close, and what page code
  left behind sends nothing after; the person's own tab is never guarded; no STUN packet and
  no preconnect leave during a run, and the settings come back. The same for a local
  adapter's page code (`tests/browser/community.e2e.mjs`), and its own code has no network in
  its world.
- The Network section (17) is tested in both browsers (`tests/browser/network.e2e.mjs`), with a
  synthetic bootstrap and registry: on the export page one source's run live with its three
  groups and its "Details of" link, a lookup refused while the run goes on, the consent said once
  with the focus on its "Ask", only the bootstrap read before it, then a blocked domain's
  redacted registrant and a contacted one's organisation, the registry asked a GET of the domain
  alone with no cookie, referrer or body, the bank's site sent nothing, the answer kept; in
  Firefox the test sites' certificate's organisation (Chrome saying nothing); 340px, 320px and
  200% zoom without sideways scroll; "Export all" of two sources as a part per adapter; the side
  panel's under its log, following its active tab. Unit tests hold the RDAP reading (published,
  redacted, absent), the bootstrap's choice, the allowlist, the limits and the cache
  (`tests/runner-rdap.test.mjs`).
- A run's domains are tested in both browsers (`tests/browser/domains.e2e.mjs`): live in the
  popup while the run goes on, then in the popup, the side panel and the adapters page, with
  the synthetic bank contacted, two declared hosts not contacted, a synthetic tracker the
  extension may reach (its method counted), a host it may not (from the page's timing) and a
  write to the bank blocked, what each domain is, nothing but hosts, kinds of method, counts
  and times kept, and every row in the popup's 340px and at 200% zoom.
- An adapter's Details page is tested in both browsers (`tests/browser/details.e2e.mjs`, and
  a catalogue adapter's in `catalogue.e2e.mjs`): opened from the adapters page and from a run's
  domains, the code shown is the installed adapter.js and the SHA-256s are the installed
  files' (the catalogue's signed one matched), the page loads only its own files and nothing
  reaches the network, the code block is reached with Tab and scrolls inside itself, and the
  page doesn't scroll sideways at 320px or at 200% zoom.
- The kill switch is tested in both browsers (`tests/browser/pause.e2e.mjs`): a paused site
  gets no content script and no rule (its page's requests pass untouched), Resume gives both
  back, a scheduled run there is skipped and reported, a run going on stops at once, "Pause
  everywhere" covers every adapter, and the popup and badge say so; and when things go wrong
  under it (`tests/browser/pause-abort.e2e.mjs`): a run going on, the pages loading again, the
  side panel following the tabs, a background that started again, the browser aborting the
  background's reads (`tests/browser/driver/faults.js`).
- Moving the pin is rerunning `scripts/pin-ilconto.mjs` with the new commit and committing
  `vendor/ilconto` and `tests/fixtures/ilconto`; the fixtures' tree checks allow those paths
  only because PIN.json pins them to Il Conto's blobs.
- Building the extension now needs Node and its dev dependencies (`npm ci`): the bundled
  adapters are wrapped at build time.
- X-3's ports go into `adapters/<name>/` (adapter.json, adapter.js; ADR-1003), one file per adapter in the
  build; the existing content scripts stay until their adapter is ported, and never share a
  world with the runner.

## Known limits

- **Firefox, a local adapter's page code on a strict page**: Firefox's MV2 build compiles it in
  the page, which a policy without `unsafe-eval` refuses; the run fails saying so. Chrome runs
  it. Bundled adapters' page code runs everywhere (5). Revisit with Firefox's MV3 build.
- **A service worker page code registers during a run** outlives the run's tab: the guard
  holds its requests while the run goes on (the initiator scope), not after. Unregistering it
  would need `browsingData`, which would remove the bank's own workers too.
- **The person's own new tabs on the institution's site during a run** are held to the
  manifest while it goes on (they aren't among the tabs excluded when it started); the tabs
  they had open are never touched.
- **What the notice can't name**: a blocked request to a host the extension may not reach,
  sent from outside the page's document (a worker, a popup, a frame), is blocked but not
  listed: `webRequest` doesn't see it and the page's timing doesn't hold it. Chrome's
  `getMatchedRules` would only count it (no host), and Firefox has no such call.
- **A request of the adapter's own redirected to a host the extension may not reach** is
  blocked, but `webRequest` can't see the block, so the run doesn't fail for it: the adapter
  gets the network error.
- **Chrome's network layer** checks methods and URLs only (Decision 2); bodies only in `ctx`.
  A method-override header is removed, not blocked.
- **Chrome's WebRTC setting** leaves TURN over TCP or TLS: with no proxy it connects
  directly. DNR doesn't see it either. Firefox turns WebRTC off.
- **Firefox makes no preconnect through the test proxy** even outside a run, so its test can
  only check the setting and that nothing connects; Chrome's test sees a preconnect without
  the guard and none with it.
- **Recipes' pages built by their scripts** read as ADR-0988 says (a fetch of the served page).
- **A run's domains (14)** count what `webRequest` sees for the hosts the extension may reach;
  a blocked host it may not reach comes from the page's own timing, every two seconds, method
  not seen, and only from the page's document (the notice's limit above: a worker's, popup's
  or frame's request to such a host isn't listed).
- **The existing content scripts start a little later at a browser's start** in Firefox, where
  they are registered when its background starts.
- **The page's own files (29)**: Chrome's DNR matches `requestDomains` as a domain and its
  subdomains, so a private suffix of the Public Suffix List under an institution's own domain
  (none of the bundled adapters' has one) would be let through there; Firefox's checks use the
  list itself. The page's timing tells a file by its initiator (`script`, `link`, `img`,
  `image`, `css`): a `<link rel=preload as=fetch>`, blocked, would count as a file in the run's
  domains. While the person browses (ADR-1021) such a host stays "outside the list".
- **Third parties and the own domains' reads (31)**: where `webRequest` can't see a host (no
  host permission), the page's timing tells what passed by its entries' initiators: an own
  domain's fetch or XHR is counted as let through, so one the guard blocked as a write there
  (a POST) shows as contacted, not blocked, in the run's domains and notice (it never reaches
  the site); a third party's entries count as its scripts only by the `script` initiator, so
  a script it loads another way is counted as blocked though it came.
- **Who owns a domain (17)** finds the registrable domain without a public suffix list: a
  registry that answers for a public suffix itself (not 404) would be named for it. A thin
  registry (`.com`, `.net`) publishes no registrant; the registrar's own RDAP server, which its
  answer links, isn't asked (the allowlist holds the bootstrap's servers only). Firefox's
  certificate organisation is for hosts the extension may reach (`webRequest`'s, 3).
