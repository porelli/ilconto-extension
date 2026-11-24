# ADR-1002: The adapter runner in the extension

- Status: Proposed
- Date: 2026-11-24
- Builds on Il Conto's ADR-0987 (the adapter package, manifest and runtime), ADR-0988 (recipes on the runtime through jco) and ADR-0989 (the remote browser's runner); stream X-2 of Il Conto's `docs/superpowers/plans/2026-11-23-equity-adapters.md`, calls 13, 17 and 18, design Decisions 1, 2 and 5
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
2. **A run, on the tab the person is on, one at a time** (`runner/runs.js`): the adapter is
   resolved (bundled, a recipe entry, or a local adapter) and its manifest read by the runtime;
   the tab must be on one of its hosts and the extension must be allowed to reach them; the
   guard goes on (3), header capture too for `capture_header`, whose page is loaded again under
   the guard so the page's own calls send them; the agent goes into the tab (5); the adapter
   runs in a realm (4); every operation the runtime's `Host` asks for comes to the background,
   which checks it again against the manifest (requests with the runtime's `checkRequest`,
   storage keys, captured headers and hosts, outputs, capabilities, a 64 MiB limit on files)
   before the agent, the capture or the run's outputs do it; any refusal of the background's
   ends the run `failed` with its code, whatever the runtime reports. **The run ends before the
   guard does**: the realm closes, a page that ran page code (or a local adapter's user script)
   is loaded again, which ends whatever that code left, the agent stops, then the capture and
   the guard go. The report (the outcome, outputs, files, progress, logs, and the adapter's
   kind, id and version for provenance) is the extension's to send to the person's Il Conto or
   save as files (X-5); a run lasts at most ten minutes.
3. **The guard** (`runner/guard.js`): `declarativeNetRequest` session rules in both browsers,
   for the run's tab: everything blocked, then GET, HEAD and OPTIONS allowed to each host
   (https, the host exactly, `*.x` for hosts under x), and POST to each declared write's URL
   (any query); plus nothing at all from the extension's own pages outside a tab (the realm).
   Firefox adds blocking `webRequest` listeners on the tab running the runtime's `checkRequest`
   on every request it may see (bodies: GraphQL mutations, a GraphQL-only write taking anything
   else; `_method`; the `query` parameter) and refusing method-override headers. Rules use ids
   from 1,000,000, cleared when the background starts.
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
   Firefox through the page bridge. Local adapters are kept in `storage.local` with their
   manifest checked by the runtime, never under a bundled adapter's id, up to 1 MiB, review
   state `local`.
7. **The adapters page** (`runner/adapters.html`, linked from the panel) lists the bundled and
   local adapters (maintainer, hosts, "shipped with the extension" or "local, unreviewed",
   `page_script` and `capture_header` flagged "needs trust"), adds a local adapter from its
   `adapter.json` and `adapter.js` after asking the browser for its hosts (optional host
   permissions `https://*/*`), removes one, and is the **first-time guide** to user scripts:
   Chrome asks the person to switch on Allow User Scripts on the extension's details page once
   (the page opens it, lists the steps, and Check again confirms); Firefox needs nothing; a
   browser that can't run them says to update it.
8. **What goes**: the background's `proxy-fetch` (and `bgFetch`, which nothing used) with its
   cookie injection and Origin rewrite, and the `cookies` permission; Wealthsimple's token is
   read from its requests without the blocking listener.
9. **Permissions added**: Chrome `scripting`, `offscreen`, `declarativeNetRequest`,
   `userScripts`; Firefox `declarativeNetRequest` and `user_scripts`; both the optional
   `https://*/*` host permission, the extension pages' `wasm-unsafe-eval`, and the bridge files
   as web-accessible resources (Chrome: dynamic URLs).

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

## Consequences

- An adapter in the extension gives what Il Conto's harness gives: the browser tests run Il
  Conto's three examples (bundled, and as local adapters) and its 63 recipe conformance runs in
  Chromium and Firefox and compare them with Il Conto's expectations, on pages served with a
  strict policy (`script-src 'self'`).
- The guard is tested at the network layer: page code sending an undeclared host or POST past
  `ctx` reaches no site in either browser, a GraphQL mutation to a declared write none in
  Firefox; once the run ends the rules are gone.
- Moving the pin is rerunning `scripts/pin-ilconto.mjs` with the new commit and committing
  `vendor/ilconto` and `tests/fixtures/ilconto`; the fixtures' tree checks allow those paths
  only because PIN.json pins them to Il Conto's blobs.
- Building the extension now needs Node and its dev dependencies (`npm ci`): the bundled
  adapters are wrapped at build time.
- X-3's ports go into `adapters/<id>/` (adapter.json, adapter.js), one file per adapter in the
  build; the existing content scripts stay until their adapter is ported, and never share a
  world with the runner.

## Known limits

- **Firefox, a local adapter's page code on a strict page**: Firefox's MV2 build compiles it in
  the page, which a policy without `unsafe-eval` refuses; the run fails saying so. Chrome runs
  it. Bundled adapters' page code runs everywhere (5). Revisit with Firefox's MV3 build.
- **Requests of the page's service workers** carry no tab and pass the tab's rules; the
  network layer holds the page's own and the adapter's requests.
- **Recipes' pages built by their scripts** read as ADR-0988 says (a fetch of the served page).
- **Chrome's network layer** checks methods and URLs only (Decision 2); bodies only in `ctx`.
