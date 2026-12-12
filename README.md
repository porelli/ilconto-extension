# Il Conto

Load dist/chrome or dist/firefox, never this folder; build with npm ci && scripts/build.sh.

**Il Conto browser extension: export your banks, investments and receipts to Il Conto.**

The extension reads your accounts, transactions, holdings, equity grants and store receipts
from the sites you are signed in to, with your own session, and sends them to your Il Conto or
saves them as files Il Conto imports: bank CSV, investment CSV, grants CSV and
`ilconto.receipts` v1 JSON. It reads the sites' own data; it never types, clicks or submits a
form on a site for you.

Supported today: Wealthsimple, TD EasyWeb, TD WebBroker, BMO, Tangerine, Canadian Tire Bank,
Canada Life (Canada); ubank, CommBank, ING, Vanguard, AustralianSuper (Australia); Morgan
Stanley at Work, Fidelity NetBenefits (United States); BIL (Luxembourg); Eurorisparmio, a
pension fund on Previnet's portal (Italy); Selfwealth (Australia); Bitstamp (crypto); Costco, the Loblaw (PC Express) banners and AliExpress
(receipts).

## Build and load

```sh
npm ci                    # the dev dependencies the build and tests use
scripts/build.sh          # dist/firefox and dist/chrome
```

- Firefox: `about:debugging` › This Firefox › Load Temporary Add-on › `dist/firefox/manifest.json`.
- Chrome: `chrome://extensions` › Developer mode › Load unpacked › `dist/chrome`.

The manifests are `manifests/firefox.json` and `manifests/chrome.json`: the repository's root
has none, so a browser refuses to load it ("manifest missing") rather than run unbuilt code.
Each build is stamped: the popup, the side panel and an adapter's Details page end with
"Build <version> · <commit> · <date>" (the commit with "-dirty" when built from uncommitted
changes), from the build's `build-info.json`; Chrome's extensions page shows it as the
version name too. Rebuild and reload the extension after a change: the line says which code
runs.

## Using it

- **The toolbar button** opens the popup: what the extension does on the current tab's site,
  the pause, the last run's domains, "Open the panel" and "Update all" ("Reload the
  extension" first when it and the background run different builds).
- **An adapter's details** (the domains it may reach, what it may send and do, its code): in
  the popup and the side panel, "Details of <adapter>" under "On this site" when the tab's
  site has an adapter, and "Adapters and their details" below it, which opens the adapters
  page; there each adapter has a "Details" button, and a filter above the list finds one by
  name or domain, by where it comes from (bundled, Il Conto's catalogue, someone's
  repository, your local ones) or among those that need an update. After a run, the adapter's name in its
  domains opens its Details too. In the side panel the ⚙ also opens the adapters page.
- **The side panel** (Chrome) or **sidebar** (Firefox): your sources, each with what it is and
  reads, its last run, Sign in (after a run that ended signed out), Details and Run; Update all with To Il Conto and Save files;
  your Il Conto; the domains of the export's runs, else of the tab's site's last run (the
  same sources page as Update all's in the toolbar popup, ADR-1041). ⇪ opens it in a tab, ☰ the catalogue.
- **Building and repairing adapters with your Il Conto's AI** (optional, off until you turn it
  on: the adapters page, "Build and repair adapters with your Il Conto's AI"; ADR-1180 to
  ADR-1185). It needs the extension connected to your Il Conto, and turning it on connects
  again for the `adapters:build` scope ("Connect again to let this browser build adapters"
  says so when a connection lacks it). The model is your household's, through your Il Conto
  only: the extension holds no key and calls no provider. On, "On this site" in the side
  panel offers "This site has no adapter: build one", and "Repair this adapter" after a run
  that ended as a changed site; each opens a build page beside the tab. You say what it
  should read; the page shows, in full, "What goes to your Il Conto's AI" before each step
  is sent: the page's masked outline (digits as 9, letters as a, Il Conto's pinned `shape`),
  the requests the page made (names, never values) and the answers of the model's looks;
  anything that still looks like a value stops it, and nothing is sent. A look is one GET,
  five seconds after the build's previous request; a rate limit, a robot check or a sign-in
  page stops the build; a site gets three builds a day. A draft is checked (its hosts, writes
  and capabilities against what the page did, a recipe preferred), run once on your page
  read-only, four weeks back, and on its own synthetic site, then shown for approval as any
  local adapter, "Built with your Il Conto's AI, not reviewed". A repair of a bundled or
  catalogue adapter is kept as `local.<site>` and takes its place ("Replaced by your
  repair") until Il Conto's own fix arrives: the panel then checks the fix on your page and
  asks which to keep, the fix by default when it passed (your repair's files saved as a zip
  first). A repair of your own adapter waits in Waiting updates with its diff. Off, nothing
  of this shows, and no run ever uses the AI.
- **Publishing your adapters** (the adapters page, "Publish your adapters"; ADR-1182): set
  up once with an id prefix, a name shown as your repository's and a passphrase, which
  keeps the minisign key the extension makes for you ("Export the key" saves its two files,
  "Import a key" takes them back; "Make a new key" signs a `key-change.json` with the old
  key when you give its passphrase). "Publish" packs the adapters you built or repaired with
  their synthetic sites, as the catalogue's signed packs under your prefix, unreviewed,
  after scanning every file for a value your build saw on the live page and for tokens not
  marked SYNTHETIC; it saves them as a zip for you to upload anywhere that serves files over
  https with no sign-in, then says the address and key to give others. A local folder is
  never a source others add. Nothing is sent anywhere, unless you sign in to GitHub on that
  page (optional): a fine-grained token for one repository of yours, kept under the same
  passphrase, with which "Publish to GitHub" commits the same files to its default branch;
  "Forget GitHub" deletes it and links to its revocation. The page also sets where people
  say an adapter works for them (an issue tracker over https, your GitHub repository's
  issues by default): an adapter of someone's repository that names one offers "Works for
  me" on its Details page after a run that ended well, which opens a prefilled issue with
  its id and version only when you press it; nothing is counted or sent otherwise.
- **Submitting an adapter to Il Conto** (the publishing page, "Submit to Il Conto"; ADR-1183):
  a code adapter you built or repaired and published is offered to Il Conto's own catalogue
  as a bundled adapter's folder (`adapters/<name>/`, its id `ilconto.<name>` proposed, under
  the extension's licence) with its catalogue entry and a description for the maintainers
  (what it reads, its domains, what needs trust and why, where you published it), after the
  same scans as publishing. Where it goes is the build's `catalogue/submit.json`: until the
  extension's repository is public, submissions are closed, the page says so, and "Save the
  submission" saves it all as a zip to keep (or send where that file says, once it says).
  Open, and signed in to GitHub with a token that may fork the repository and open pull
  requests on it, "Open a pull request" commits it on a branch of your fork (of the
  repository itself, for a maintainer), with both builds' manifests granting its domains, signed off with your repository's name and GitHub's
  no-reply address, and opens the pull request; you tick first that you may submit it
  under its licence. A recipe isn't submitted yet: the extension bundles no recipe. Once
  accepted, Il Conto's own version (from its catalogue, the one `catalogue/submit.json`
  names, or bundled in a new build) is offered in the panel's "On this site": add it from
  the catalogue page, then "Switch to Il Conto's" after its check on your page (your copy's
  files saved as a zip), or keep your copy.
- **Someone's repository** (added on the catalogue page by its https address and key): its
  adapters say "Not reviewed by Il Conto" with the repository's name, address and key
  wherever they are named, every install and update waits for your approval, they never
  take a bundled adapter's id or one another repository already lists, and a key change is
  followed only when the old key signed it (said at the next update); otherwise nothing from
  it is used until you add it again with its new key.

## Languages

The extension's own words are in `_locales/<lang>/messages.json`, one file per language, in
the browsers' format (ADR-1096): English, French, Italian, German, Spanish and Portuguese
(Brazilian), each with every key, the catalogue's adapter notes (`catalogue/adapters.json`) in
the same six. A key a language lacks is said in English. Words nobody has reviewed yet are
listed in `_locales/<lang>/_unreviewed.json` (as Il Conto marks its drafts, ADR-1292; the
browsers read only `messages.json`, and a build copies only that): a reviewer reads them in
place, corrects them and takes their keys off the list. Add a language by adding its file,
then `node scripts/build-locales.mjs --format` and `npm test` (which holds every language in
`COMPLETE` to every key and its placeholders); `node scripts/build-locales.mjs --missing <lang>`
lists what a language still lacks.

## Tests

```sh
npm test                  # node --test, Node 22 or later
npm run coverage          # the same, with the gate: 100% of the runner's, its scripts' and the bundled adapters' lines
npm run lint              # ESLint on the runner, the bundled adapters and their tooling
npm run test:browser      # Chromium (npx playwright-core install chromium) and Firefox
ILCONTO_BIN=<Il Conto's release binary> npm run test:browser   # also exports to a real Il Conto
ILCONTO_BIN=<Il Conto's release binary> npm test             # also Costco, from the signed catalogue, imported by a real Il Conto
npm run check:pin         # Il Conto's pinned files are as vendor/ilconto/PIN.json pins them
```

Il Conto keeps no real bank's or store's adapter, not even as test data (its ADR-0980): the
check that this catalogue's adapters install and import there is this repository's
(`tests/catalogue-costco.test.mjs`, on the Il Conto it pins).

Tests use synthetic fixtures only. Never commit real statements, exports, page captures or
tokens: `.playwright-mcp/`, `.superpowers/` and `dist/` stay ignored, and a test fails if a
data file is tracked (Il Conto's synthetic fixtures in `tests/fixtures/ilconto/` only as
`PIN.json` pins them, a bundled adapter's in `adapters/<name>/pages/` only as pages its
synthetic site serves, every token in them marked `SYNTHETIC`). CI (`.github/workflows/ci.yml`) runs all of these and builds both
manifests. On a pull request that adds an adapter ("Submit to Il Conto", ADR-1183) its
`submission` job lists what the adapter adds against the others and scans every file
(`node scripts/submission.mjs --base <commit>`); the new folder runs in the submissions'
suites (`tests/adapters-submitted.test.mjs`, `tests/browser/bundled-submitted.e2e.mjs`) as
every bundled adapter's does in its stream's. A maintainer reviews it with
`docs/submission-review.md`; labelling it `ai-review` asks the project's own runner's model
to go through the same checklist and comment its flags (`.github/workflows/ai-review.yml`,
skipped with a note until the repository's `AI_REVIEW_RUNNER`, `AI_REVIEW_URL` and
`AI_REVIEW_MODEL` variables say the runner is there; never a cloud key).

## Adapters

Il Conto's adapters run in the extension under the guard its design asks for
([docs/adr/1002-the-runner-in-the-extension.md](docs/adr/1002-the-runner-in-the-extension.md)):
bundled ones from `adapters/` (ported from the clients above so far: Tangerine, TD EasyWeb,
TD WebBroker and BMO; ubank, ING, CommBank, Vanguard, AustralianSuper and Canada Life;
Wealthsimple, [ADR-1003](docs/adr/1003-the-adapters-ported.md); BIL, Eurorisparmio, Selfwealth and Bitstamp,
written for the runner from the start; Costco's, the Loblaw
banners' and AliExpress's receipts, [ADR-1004](docs/adr/1004-costco-and-loblaw-receipts.md); each with its
synthetic pages and the run they give, `ILCONTO_BLESS=1 node --test tests/adapters-*.test.mjs
tests/adapter-*.test.mjs` to rewrite it), recipes from Il Conto's catalogue, and local adapters you add
on the adapters page (the ⚙ in the panel), once you approved the domains each may reach,
which run as user scripts once you allow them (Chrome asks once; the page shows how). A run
works in a tab of its own, closed when it ends, and its notice lists what the guard blocked;
the toolbar popup, the panel and the adapters page show its domains, live while it runs:
contacted, not contacted and blocked, and what each is (ADR-1002, decision 14; a blocked host
the adapter's manifest lists as known blocked says its note, and stays blocked, decision 18).
Beyond the manifest's `hosts`, a run lets through only the page's own files and reads: GETs of
scripts, style sheets, images, fonts, `other`s and fetches or XHRs from any host under one of
the manifest's `institutions`' registrable domains (by the Public Suffix List;
`assets.loblaws.ca` under `loblaws.ca`), shown as "The site's own files (loblaws.ca)"
(decisions 29 and 31); and the third parties the site can't run without, its `third_parties`:
GETs of scripts from each one's host exactly as written (`*.x` only over a registrable domain,
never a public suffix), or what else its `may` says (`styles`, `fonts`, `reads` for fetches
and XHRs), shown as "Allowed by the adapter: the site's bot check" (decision 31). Frames and
writes to them stay blocked, and so does every other third party. A request the guard let
through that the person's network refuses (a refused connection, a name a blocker didn't
resolve, its `0.0.0.0`, a proxy's refusal) is shown apart, "Refused by your network", never as
blocked or contacted, where the extension may see its host. An adapter that adds a third
party, or lets one do more, waits for your approval as one adding a domain does.
An adapter that declares `navigate` (Il Conto's ADR-1228; Amazon's stores, whose order
lists come whole only to a page you open) opens pages of its own domains in the run's tab,
one at a time, as you would, and reads each once it loaded: the run's tab is its own copy of
yours, so your tab stays where it was, and each page is checked as its other requests are.
Each adapter has a Details page (its "Details" button on the adapters page, "Details of
<adapter>" in the popup and the side panel on its site, or its name in a run's domains): who made it and where it came from, the SHA-256 of its installed adapter.js
and adapter.json to compare with the catalogue's signed entry or the repository's files, the
domains it may reach and why, what it may send, what each of its capabilities lets it do,
what it produces, its code (read-only, with a Copy button) and its last run (decision 15).
The catalogue (the ☰ in the panel) lists what signed repositories offer, as Il Conto's
catalogue does (Il Conto's ADR-0996): you add a repository by its https address and minisign
public key, and nothing it lists is shown unless its index carries that key's signature. You
add a code adapter or a recipe once you approved, in plain text, what it may reach and do; an
update that asks for more waits for your approval again, and "Copy as a new adapter" makes a
local, unreviewed copy (and saves its files as a zip).
The toolbar button opens the panel and pauses the extension on a site or everywhere, so you
can use a supported site without it; the panel has the same controls, for the tab you are on. Il Conto's runtime is pinned in `vendor/ilconto/`:
`ILCONTO_REPO=<Il Conto checkout> node scripts/pin-ilconto.mjs --rev <commit>` moves the pin,
`--check` compares it with that commit. Both build in one fixed folder (`ilconto-pin-build` in the
temporary folder, which the output depends on), so two at once take turns: the second waits on
the lock file beside it and says so.

A bundled adapter is a folder `adapters/<name>/` (ADR-1003): `adapter.json` (its manifest,
id `ilconto.<name>`), `adapter.js`, `harness.json` (the page a run starts on, what it holds,
`since` and the clock), `expected.json` and `pages/` (synthetic pages in Il Conto's
`site.json` format). `tests/helpers/bundled.mjs` names the stream that ported each; that
stream's harness and suites (`tests/adapters-<stream>.test.mjs`, `tests/adapter-<name>.test.mjs`)
run it on its pages with Il Conto's runtime and compare `expected.json`, and its browser suite
(`tests/browser/bundled-<stream>.e2e.mjs`, `stores.e2e.mjs`) runs the same in both browsers, the
pages served at the adapter's own hosts by the tests' proxy. Every site is ported (ADR-1003,
"The ports finished"); every one passes Il Conto's read-only rules, CTFS since it reads its
cards from the profile its app keeps in session storage and its `csrftoken` from the site's
own cookie (ADR-1003, 2026-12-02; a declared `read_cookie`, Il Conto's ADR-1246). The content scripts the extension had before are gone (ADR-1041): every
site runs as its adapter, under the guard.

## Update all, to Il Conto or as files

The sources page (the side panel, and Update all in the toolbar popup) keeps your sources: the
adapters to export, each with the page its export starts on. "Add sources" adds them in one
screen ([ADR-1350](docs/adr/1350-adding-sources-in-one-screen.md)): every adapter not yet a
source, grouped by country, then by type (banks, credit cards, investments, pensions, stock
plans, crypto, stores; each group folds, says how many of its rows are ticked and has "Tick
all"), with a search (a name, a bank's or store's other names, a domain) and a country and a
type filter that narrow it as you type and keep every tick (those they hide still added),
those you use ticked and saying why (a tab open on its site in this window, receipts
your Il Conto has from its stores, an account with it in your Il Conto, a run in this browser),
each with its start page filled in and, for a bank or broker your Il Conto has, its first export
from the day after the last day it has (Il Conto's ADR-1352,
`GET /api/v1/import/institutions`; an Il Conto without it: from the start, as before),
then "Add N sources"; another first day only under "Change the start". It opens on "Yours":
the adapters that brought your data (your Il Conto keeps them for you after each export it
takes, Il Conto's ADR-1353), ticked first with the day each last did, so your usual sources
are one click away on any browser; "Stop suggesting this" leaves one out (with an Undo, and
"Suggest again" under "Stopped suggesting"), removing no source and nothing imported; an Il
Conto without it: no "Yours", the rest as before. "On this site" adds the tab's
site, or every supported site open in the window, in one click; sources ticked in the list are
removed at once, with one Undo. Update all (once "Export all")
runs them one after the other, each in a tab of its own, and says per source how it ended, in
the words Il Conto's Sources page uses; the source running says so in its row. A site that
signed you out doesn't end the export: it waits for you
([ADR-1351](docs/adr/1351-update-all-waits-for-you-to-sign-in.md)). Its sign-in page comes to
the front, with a strip at its top and the panel both saying "Waiting for you to sign in to
<name> (2 of 6)", and "Skip this one" and "Stop"; once you're in, the source carries on by
itself from that tab (each page the tab loads, it checks again; never on a timer), while the
others run meanwhile. Before it starts, the panel says how many may ask you to sign in, and
those go first, so you sign in at the start and can then leave it. Each source's line says
its state (waiting, running, waiting for you, done, skipped, failed), with "Go to its tab". To Il Conto sends what each read
to your Il Conto, once you connected the extension there (Connect shows a code to approve on
your Il Conto; it may only import, `import:write`): rows and balances wait for you in Il
Conto's import review and account mapping, with the adapter that read them. Connect it in
each browser you use: each is listed in Il Conto (Settings › Extension) under its own name,
such as "Firefox on macOS", and signed out there on its own; connecting the same browser again
replaces only its own link (amendment of 2026-11-28). Save files saves
the files instead, or as well; each source remembers when it last reached Il Conto and files,
and its next export starts a week before the earlier of the two you chose
([docs/adr/1005-export-all-and-export-to-il-conto.md](docs/adr/1005-export-all-and-export-to-il-conto.md)).
Each source says what Il Conto did with its rows ("1 new, 791 already imported, 0 waiting for
review", and why rows wait; how many receipts wait in your Inbox, with "Open your Inbox", and how many were refused), or ends failed when Il Conto couldn't import it (and why), and "Export everything again" (on the export page, and on the
adapter's Details page) makes its next export send its whole history, once you confirm
([docs/adr/1052-export-everything-again-counts-and-opening-balances.md](docs/adr/1052-export-everything-again-counts-and-opening-balances.md)).
An adapter whose manifest declares `known` (Il Conto's ADR-1283; Amazon's stores) is told,
on a run to Il Conto alone of a source that reached it before, what your Il Conto already
has of its stores: the receipts' numbers, whether each is complete, and the items whose
details it has, never names or amounts, asked once before the run's guard goes on and kept
for that run only. Amazon's then skips the orders and product pages Il Conto has
([docs/adr/1329-the-extension-tells-a-run-what-il-conto-already-has.md](docs/adr/1329-the-extension-tells-a-run-what-il-conto-already-has.md)).
A run for files, the first export and the one after "Export everything again" read
everything. Declaring `known` is approved as a domain is, and an update adding a kind waits
for your approval.

## Publishing the catalogue

A tag `vX.Y.Z` releases the extension and publishes its catalogue for Il Conto's browsers
(Il Conto's ADR-1357, [ADR-1358](docs/adr/1358-the-catalogue-published-for-il-contos-browsers.md),
[`.github/workflows/release.yml`](.github/workflows/release.yml)): every CI check; both store
builds, zipped; the catalogue (one signed pack per bundled adapter, `index.json` and its
minisign signature), checked to hold the zips' very adapters and verified with the public key
alone (`scripts/verify-catalogue.mjs` and `minisign -V -H`); then GitHub Pages at
<https://porelli.github.io/ilconto-extension/>, and the GitHub release made public once Pages
serves it. The catalogue is published at the tag, without waiting for the stores' reviews.
Il Conto compiles in that address (`DEFAULT_CATALOGUE_URL`) and `catalogue/minisign.pub`'s key
(`DEFAULT_CATALOGUE_KEY`). Only the job that signs reads the key, in the `release`
environment, whose required reviewer approves each release before it starts.

`catalogue/minisign.pub` is a placeholder until the key is made: a release stops at once while
it says `PLACEHOLDER`.

### The first release, step by step

1. **Make the key** (you, on a trusted machine, outside the repository): an Ed25519 minisign
   key without a password.

   ```sh
   minisign -G -E -W -p minisign.pub -s ilconto-catalogue.key
   ```

   minisign 2 needs `-E`: without it it makes an SLH-DSA key, which neither this repository
   nor Il Conto reads (minisign 0.x has no `-E`, and its keys are Ed25519). `-W`: no password,
   as the release signs unattended (the merchants repository's ADR-0009 does the same).
   `node scripts/build-catalogue.mjs --new-key ilconto-catalogue` makes the same kind of pair
   (`ilconto-catalogue.key`, mode 600, and `ilconto-catalogue.pub`). Never commit the `.key`.
2. **Commit its public half** (you, or the operator from your `minisign.pub`): replace
   `catalogue/minisign.pub` with it, check the pair, and commit.

   ```sh
   cp minisign.pub catalogue/minisign.pub
   ILCONTO_CATALOGUE_KEY_FILE=ilconto-catalogue.key node scripts/build-catalogue.mjs --check-key catalogue/minisign.pub
   git commit -s -m "chore(catalogue): Commit the catalogue's public key" catalogue/minisign.pub
   ```

   Its second line is what Il Conto compiles in as `DEFAULT_CATALOGUE_KEY`.
3. **Publish the repository** (the operator): public on GitHub as `porelli/ilconto-extension`,
   with main and its history mirrored there.
4. **Make the `release` environment** (you, Settings › Environments › New environment):
   name `release`; tick **Required reviewers** and add yourself (and anyone else who may
   approve a release; leave "Prevent self-review" off if you approve your own tags); under
   **Deployment branches and tags** choose "Selected branches and tags" and add the tag rule
   `v*`. The required reviewer is part of the release's design: don't remove it.
5. **Set the secret** (you): in the `release` environment, **Add environment secret**
   `CATALOGUE_MINISIGN_KEY`, its value the whole text of `ilconto-catalogue.key` (both lines,
   `cat ilconto-catalogue.key`). There is no password secret. Then delete
   `ilconto-catalogue.key` from the machine, unless you keep an offline copy to sign by hand.
6. **Set the reviewers** (you, Settings › Secrets and variables › Actions › Variables): the
   repository variable `CATALOGUE_REVIEWERS`, the GitHub accounts that review what merges,
   comma-separated (for example `porelli`); every pack names them as its reviewers. Set
   `CATALOGUE_MAINTAINERS` too if the maintainers aren't the repository's owner.
7. **Turn on Pages** (you, Settings › Pages): Build and deployment › Source: **GitHub
   Actions**. GitHub then makes the `github-pages` environment, which deploys only from the
   default branch: in Settings › Environments › `github-pages` › Deployment branches and tags,
   add the tag rule `v*`, or the release's deploy is refused.
8. **Ask before outsiders' runs** (you, Settings › Actions › General): "Require approval for
   all outside collaborators".
9. **Tag the release** (the operator): with `package.json`, `manifests/firefox.json` and
   `manifests/chrome.json` at version `X.Y.Z` on main, and `vX.Y.Z` higher than every other
   `v*` tag (an older one stops):

   ```sh
   git tag -a vX.Y.Z -m "Il Conto extension vX.Y.Z"
   git push origin vX.Y.Z
   ```

10. **Approve it** (you, Actions › Release): once CI passed on the tag, the run waits for the
    `release` environment's review; approve it. The build signs, verifies and uploads, the
    deploy publishes Pages, and the release becomes public. Check it from anywhere:

    ```sh
    curl -fsSO https://porelli.github.io/ilconto-extension/index.json
    curl -fsSO https://porelli.github.io/ilconto-extension/index.json.minisig
    minisign -V -H -p catalogue/minisign.pub -m index.json -x index.json.minisig
    ```

Then Il Conto is given the address and the key: `DEFAULT_CATALOGUE_URL`
(`https://porelli.github.io/ilconto-extension/`) and `DEFAULT_CATALOGUE_KEY` (the second line of
`catalogue/minisign.pub`), in its `crates/datapacks/src/repositories.rs`.

### Rotating the key

Il Conto first: a release of it with the new `DEFAULT_CATALOGUE_KEY` (instances trust only the
key they were built with, and keep the adapters they have meanwhile). Then here: make the new
pair as in step 1, commit the new `catalogue/minisign.pub` and replace the secret
`CATALOGUE_MINISIGN_KEY` together (the release refuses a secret that isn't
`catalogue/minisign.pub`'s), and tag a release.

## Design

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): what each file does.
- The extension's decisions are Il Conto's ADRs (one sequence for both repositories, the
  extension's from ADR-1001), with the design in Il Conto's
  `docs/superpowers/specs/2026-11-23-bank-adapters-design.md`.

## Licence

The Il Conto extension is free software, licensed under the
[GNU Affero General Public License v3.0 or later](LICENSE) (`AGPL-3.0-or-later`), as Il Conto
is. Contributions are signed off (`git commit -s`).

`lib/pdf.min.js` and `lib/pdf.worker.min.js` are [pdf.js](https://github.com/mozilla/pdf.js)
3.11.174, Copyright Mozilla Foundation, Apache-2.0 ([lib/LICENSE-pdf.js.txt](lib/LICENSE-pdf.js.txt)).
