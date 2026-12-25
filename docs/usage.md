# Using the extension

The popup, the side panel, the Site scripts page, publishing, repositories and the export in
detail. A site script is what reads a bank's or store's site; the code calls it an adapter,
and the sections for developers below keep that word. The [README](../README.md) has the short version.

## The popup, the panel and the Site scripts page

- **The toolbar button** opens the popup, about the current tab only ("Reload the extension"
  first when it and the background run different builds). On a supported site: its source by
  name, its last run and what that run blocked (folded), and "Export <name>"; a site that isn't
  a source yet has "Add and export", and a quieter "Just this once" that exports it without
  adding it. While it runs, what it reads, the rows so far and for how long, and "Go to its
  tab"; when it reads in your own tab, "Reading in your tab": keep that tab open, on its site,
  until it ends. Its pause is under "Pause...". On a page it doesn't run on: how many sources
  you have and how many need you, and "Open the panel", whose home has Export all. Not
  connected yet: "Set up", which opens Settings at Your Il Conto. An export started anywhere (the
  popup, a panel in any window or in a tab) shows in every one of them that is open.
- **A site script's details** (the domains it may reach, what it may send and do, its code): in
  the side panel, "Details of <site script>" on the screen of the tab's site (in its source's
  history), and Settings › For developers (the panel's ⚙), which links the Site
  scripts page; there each site script has a "Details" button, and a filter above the list finds one by
  name or domain, by where it comes from (bundled, Il Conto's catalogue, someone's
  repository, your local ones) or among those that need an update. After a run, the site script's name in its
  domains opens its Details too.
- **The side panel** (Chrome) or **sidebar** (Firefox), by source: its home lists your sources, one
  line each with its state in an icon and words (running for how long, waiting for you, up next,
  its last run), then Export all, where it goes ("It goes to Il Conto.", with Change, which opens
  Settings › Updating) and Add sources (Settings, Add sources open); the chip in the header says
  whether you're connected and opens Settings › Your Il Conto.
  A line opens that source's screen, about it only: what it does now (what it reads, Go to its
  tab, Skip this one, Stop; else Export <name> with where it goes and Change, and Sign in after a
  run that ended signed out),
  its last run with what was blocked ("Blocked as usual: N hosts", folded; a warning only for a
  host its site script doesn't expect), its history (This tab now, the last run's network, its
  earlier runs, Details of the site script) and a link to Settings › Sources (Export everything
  again, Remove). On a
  supported site not yet a source, its screen offers "Add and export" and "Just this once". The
  panel opens on the tab's source, else the home; during Export all, on the source waiting for
  you, else the one running, until you choose a screen. It follows the tab you go to, or a tab
  that goes to another site; a page it opened (Settings, Details, Il Conto's review), gone to and
  come back from, leaves it on the screen it was on. ⇪ opens the panel in a tab, ⚙ Settings,
  ◐ changes the theme. Each screen has one status region, which says what your last step did.
- **Settings** (a page in a tab, the panel's ⚙): Your Il Conto (Connect, Disconnect), Sources
  (each with its start page and last exports, Export everything again, Remove with Undo, Select
  for Remove N sources, and Add sources), Updating (where Export all and a source's own export
  send: To Il Conto, Save files; files while not connected, then To Il Conto alone unless you choose otherwise), Pause (what is paused, each with Resume, and Pause everywhere
  for how long), Catalogue (updates waiting for your approval, your repositories), Look (the
  theme; the words follow the browser's language) and For developers (the Site scripts,
  Catalogue and Publish pages, and the build id). One status region, under its header.
- **Building and repairing site scripts with your Il Conto's AI** (optional, off until you turn it
  on: the Site scripts page, "Build and repair site scripts with your Il Conto's AI"; ADR-1180 to
  ADR-1185). It needs the extension connected to your Il Conto, and turning it on connects
  again for the `adapters:build` scope ("Connect again to let this browser build site scripts"
  says so when a connection lacks it). The model is your household's, through your Il Conto
  only: the extension holds no key and calls no provider. On, the side panel's home offers "This site has no site script: build one", and the site's screen
  "Repair this site script" after a run that ended as a changed site; each opens a build page beside the tab. You say what it
  should read; the page shows, in full, "What goes to your Il Conto's AI" before each step
  is sent: the page's masked outline (digits as 9, letters as a, Il Conto's pinned `shape`),
  the requests the page made (names, never values) and the answers of the model's looks;
  anything that still looks like a value stops it, and nothing is sent. A look is one GET,
  five seconds after the build's previous request; a rate limit, a robot check or a sign-in
  page stops the build; a site gets three builds a day. A draft is checked (its hosts, writes
  and capabilities against what the page did, a data-only site script preferred), run once on your page
  read-only, four weeks back, and on its own synthetic site, then shown for approval as any
  local site script, "Built with your Il Conto's AI, not reviewed". A repair of a bundled or
  catalogue site script is kept as `local.<site>` and takes its place ("Replaced by your
  repair") until Il Conto's own fix arrives: the panel then checks the fix on your page and
  asks which to keep, the fix by default when it passed (your repair's files saved as a zip
  first). A repair of your own site script waits in Waiting updates with its diff. Off, nothing
  of this shows, and no run ever uses the AI.
- **Publishing your site scripts** (the Site scripts page, "Publish your site scripts"; ADR-1182): set
  up once with an id prefix, a name shown as your repository's and a passphrase, which
  keeps the minisign key the extension makes for you ("Export the key" saves its two files,
  "Import a key" takes them back; "Make a new key" signs a `key-change.json` with the old
  key when you give its passphrase). "Publish" packs the site scripts you built or repaired with
  their synthetic sites, as the catalogue's signed packs under your prefix, unreviewed,
  after scanning every file for a value your build saw on the live page and for tokens not
  marked SYNTHETIC; it saves them as a zip for you to upload anywhere that serves files over
  https with no sign-in, then says the address and key to give others. A local folder is
  never a source others add. Nothing is sent anywhere, unless you sign in to GitHub on that
  page (optional): a fine-grained token for one repository of yours, kept under the same
  passphrase, with which "Publish to GitHub" commits the same files to its default branch;
  "Forget GitHub" deletes it and links to its revocation. The page also sets where people
  say a site script works for them (an issue tracker over https, your GitHub repository's
  issues by default): a site script of someone's repository that names one offers "Works for
  me" on its Details page after a run that ended well, which opens a prefilled issue with
  its id and version only when you press it; nothing is counted or sent otherwise.
- **Submitting a site script to Il Conto** (the publishing page, "Submit to Il Conto"; ADR-1183):
  a site script with code you built or repaired and published is offered to Il Conto's own catalogue
  as a bundled adapter's folder (`adapters/<name>/`, its id `ilconto.<name>` proposed, under
  the extension's licence) with its catalogue entry and a description for the maintainers
  (what it reads, its domains, what needs trust and why, where you published it), after the
  same scans as publishing. Where it goes is the build's `catalogue/submit.json`: submissions are open
  since the repository went public (2026-12-12). While a build's file says they are closed,
  the page says so, and "Save the submission" saves it all as a zip to keep (or send where
  that file says). Open, and signed in to GitHub with a token that may fork the repository and open pull
  requests on it, "Open a pull request" commits it on a branch of your fork (of the
  repository itself, for a maintainer), with both builds' manifests granting its domains, signed off with your repository's name and GitHub's
  no-reply address, and opens the pull request; you tick first that you may submit it
  under its licence. A data-only site script isn't submitted yet: the extension bundles none. Once
  accepted, Il Conto's own version (from its catalogue, the one `catalogue/submit.json`
  names, or bundled in a new build) is offered on its site's screen in the panel: add it from
  the catalogue page, then "Switch to Il Conto's" after its check on your page (your copy's
  files saved as a zip), or keep your copy.
- **Someone's repository** (added on the catalogue page by its https address and key): its
  site scripts say "Not reviewed by Il Conto" with the repository's name, address and key
  wherever they are named, every install and update waits for your approval, they never
  take the id of a site script the extension ships or one another repository already lists, and a key change is
  followed only when the old key signed it (said at the next update); otherwise nothing from
  it is used until you add it again with its new key.

## How site scripts run

Il Conto's site scripts run in the extension under the guard its design asks for
([docs/adr/1002-the-runner-in-the-extension.md](adr/1002-the-runner-in-the-extension.md)):
bundled ones from `adapters/` (ported from the clients above so far: Tangerine, TD EasyWeb,
TD WebBroker and BMO; ubank, ING, CommBank, Vanguard, AustralianSuper and Canada Life;
Wealthsimple, [ADR-1003](adr/1003-the-adapters-ported.md); BIL, Eurorisparmio, Selfwealth and Bitstamp,
written for the runner from the start; Costco's, the Loblaw
banners' and AliExpress's receipts, [ADR-1004](adr/1004-costco-and-loblaw-receipts.md); each with its
synthetic pages and the run they give, `ILCONTO_BLESS=1 node --test tests/adapters-*.test.mjs
tests/adapter-*.test.mjs` to rewrite it), data-only ones from Il Conto's catalogue, and local ones you add
on the Site scripts page (the ⚙ in the panel), once you approved the domains each may reach,
which run as user scripts once you allow them (Chrome asks once; the page shows how). A run
works in a tab of its own, closed when it ends, and its notice lists what the guard blocked;
the panel, the Site scripts page and its Details page show its domains, live while it runs
(the popup, what its last run blocked, folded):
contacted, not contacted and blocked, and what each is (ADR-1002, decision 14; a blocked host
the adapter's manifest lists as known blocked says its note, and stays blocked, decision 18).
Beyond the manifest's `hosts`, a run lets through only the page's own files and reads: GETs of
scripts, style sheets, images, fonts, `other`s and fetches or XHRs from any host under one of
the manifest's `institutions`' registrable domains (by the Public Suffix List;
`assets.loblaws.ca` under `loblaws.ca`), shown as "The site's own files (loblaws.ca)"
(decisions 29 and 31); and the third parties the site can't run without, its `third_parties`:
GETs of scripts from each one's host exactly as written (`*.x` only over a registrable domain,
never a public suffix), or what else its `may` says (`styles`, `fonts`, `reads` for fetches
and XHRs), shown as "Allowed by the site script: the site's bot check" (decision 31). Frames and
writes to them stay blocked, and so does every other third party. A request the guard let
through that the person's network refuses (a refused connection, a name a blocker didn't
resolve, its `0.0.0.0`, a proxy's refusal) is shown apart, "Refused by your network", never as
blocked or contacted, where the extension may see its host. An adapter that adds a third
party, or lets one do more, waits for your approval as one adding a domain does.
An adapter that declares `navigate` (Il Conto's ADR-1228; Amazon's stores, whose order
lists come whole only to a page you open) opens pages of its own domains in the run's tab,
one at a time, as you would, and reads each once it loaded: the run's tab is its own copy of
yours, so your tab stays where it was, and each page is checked as its other requests are.
A bundled site script may also pause between its calls, for a site that wants them spaced
(Bitstamp reads its card history in one request, and any periods after it two seconds apart), and keep a little for its
source between exports (ADR-1002 decision 41). Bitstamp reads more than 90 days back only
once you confirmed it's you on Bitstamp within the hour (its Transaction History's export of a
range older than 90 days asks for your password and authenticator code): without it the run
says so before reading anything.
Each site script has a Details page (its "Details" button on the Site scripts page, "Details of
<site script>" in the side panel on its site, or its name in a run's domains): who made it and where it came from, the SHA-256 of its installed adapter.js
and adapter.json to compare with the catalogue's signed entry or the repository's files, the
domains it may reach and why, what it may send, what each of its capabilities lets it do,
what it produces, its code (read-only, with a Copy button) and its last run (decision 15).
The catalogue (its repositories in Settings › Catalogue; what they list on the Catalogue
developer page, linked from Settings › For developers) lists what signed repositories offer, as Il Conto's
catalogue does (Il Conto's ADR-0996): you add a repository by its https address and minisign
public key, and nothing it lists is shown unless its index carries that key's signature. You
add a site script, with code or of data only, once you approved, in plain text, what it may reach and do; an
update that asks for more waits for your approval again, and "Copy as a new site script" makes a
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
site runs as its site script, under the guard.

## Export all, to Il Conto or as files

Settings › Sources keeps your sources (the side panel lists them and runs them): the
site scripts to export, each with the page its export starts on. "Add sources" adds them in one
screen ([ADR-1350](adr/1350-adding-sources-in-one-screen.md)): every site script not yet a
source, grouped by country, then by type (banks, credit cards, investments, pensions, stock
plans, crypto, stores; each group folds, says how many of its rows are ticked and has "Tick
all"), with a search (a name, a bank's or store's other names, a domain) and a country and a
type filter that narrow it as you type and keep every tick (those they hide still added),
those you use ticked and saying why (a tab open on its site in this window, receipts
your Il Conto has from its stores, an account with it in your Il Conto, a run in this browser),
each with its start page filled in and, for a bank or broker your Il Conto has, its first export
from the day after the last day it has, asked again when it runs (Il Conto's ADR-1352,
`GET /api/v1/import/institutions`; an Il Conto without it: from the start, as before),
then "Add N sources"; another first day only under "Change the start". It opens on "Yours":
the site scripts that brought your data (your Il Conto keeps them for you after each export it
takes, Il Conto's ADR-1353), ticked first with the day each last did, so your usual sources
are one click away on any browser; "Stop suggesting this" leaves one out (with an Undo, and
"Suggest again" under "Stopped suggesting"), removing no source and nothing imported; an Il
Conto without it: no "Yours", the rest as before. "On this site" adds the tab's
site, or every supported site open in the window, in one click; sources ticked in the list are
removed at once, with one Undo. Export all
runs them one after the other, each in a tab of its own, and says per source how it ended, in
the words Il Conto's Sources page uses; the source running says so in its row. A site that
signed you out doesn't end the export: it waits for you
([ADR-1351](adr/1351-update-all-waits-for-you-to-sign-in.md)). Its sign-in page comes to
the front, with a strip at its top and the panel both saying "Waiting for you to sign in to
<name> (2 of 6)", and "Skip this one" and "Stop"; once you're in, the source carries on by
itself from that tab (each page the tab loads, it checks again; never on a timer), while the
others run meanwhile. A site that asks you to confirm it's you though you're signed in (Bitstamp's
security code) waits the same way with the site script's own words of what to do, and "Run
again" on the strip and in the panel, as its confirmation loads no page to wake it (amendment of
2026-12-24). A site whose check holds back part of a run until one of its pages has loaded in your tab
(Bitstamp's card history, until its Transaction History loads after a fresh sign-in) sends what it
read and waits too: the strip and the panel say so with the site script's words and "Open
Transaction History" (the page it names). Press it, or open that page in the tab yourself: once it
loads, the source carries on by itself and reads only the days it missed. When the site's check
stops a run before it reads anything (Bitstamp's, on a tab left open for hours), it waits the same
way, whether you send to Il Conto or save files, and never asks you to sign in: once the page
loads, the run reads everything. The extension never loads that page without your press ([ADR-1005](adr/1005-export-all-and-export-to-il-conto.md)
decision 17). Before it starts, the panel says how many may ask you to sign in, and
those go first, so you sign in at the start and can then leave it. Each source's line says
its state (waiting, running, waiting for you, done, skipped, failed), with "Go to its tab". To Il Conto sends what each read
to your Il Conto, once you connected the extension there (type its address, `money.example.com`
will do: a bare host is taken as https, and the address Connect will use shows under the field;
Connect shows a code to approve on your Il Conto; it may only import, `import:write`): rows and balances wait for you in Il
Conto's import review and account mapping, with the site script that read them. Connect it in
each browser you use: each is listed in Il Conto (Sources › Use the extension) under its own name,
such as "Firefox on macOS", and disconnected there on its own; connecting the same browser again
replaces only its own link (amendment of 2026-11-28). Once connected, exports go to Il Conto
alone until you choose otherwise in Settings › Updating. Save files saves
the files instead, or as well; each source remembers when it last reached Il Conto and files,
and its next export starts a week before the earlier of the two you chose
([docs/adr/1005-export-all-and-export-to-il-conto.md](adr/1005-export-all-and-export-to-il-conto.md)).
To Il Conto, it starts earlier still only when your Il Conto lacks something its exports sent
(you undid a run there, it still waits for review, or you deleted rows): a week before the last
day Il Conto has of the bank's accounts (`GET /api/v1/import/institutions`), or of the store's
orders, asked before each export, when that is before the newest row the source's exports
delivered; from the start when it has none of them, never before the first day you chose; as
before when Il Conto doesn't answer. An account with nothing new for months doesn't pull its
exports back (amendment of 2026-12-23, decision 15). When Il Conto lists each of the bank's
accounts with its own last day, each account's newest row delivered is set against that
account's day: accounts whose last rows fall on different days don't pull the export back,
only one Il Conto is behind on (amendment of 2026-12-24). A site script may keep a little for its
source between exports (Bitstamp keeps how many of its amounts were rounded from below the cent,
for its balances' tolerance, counted afresh each time it reads its whole history), kept once Il
Conto took a complete export and dropped by "Export everything again" (ADR-1002 decision 41).
An export that ends partial only because a part of it stopped (Bitstamp's security check cutting
its card history) is kept the same way once Il Conto took it: "Export everything again" is over,
and the next export reads from its last one, with only that part again (ADR-1005 decision 16). Only a first day you chose under "Change the start" is kept as a bound.
Each source says what Il Conto did with its rows ("1 new, 791 already imported, 0 waiting for
review", and why rows wait; how many receipts wait in your Inbox, with "Open your Inbox", and how many were refused), or ends failed when Il Conto couldn't import it (and why), and "Export everything again" (in Settings › Sources, and on the
site script's Details page) makes its next export send its whole history, once you confirm
([docs/adr/1052-export-everything-again-counts-and-opening-balances.md](adr/1052-export-everything-again-counts-and-opening-balances.md)).
An adapter whose manifest declares `known` (Il Conto's ADR-1283; Amazon's stores) is told,
on a run to Il Conto alone of a source that reached it before, what your Il Conto already
has of its stores: the receipts' numbers, whether each is complete, and the items whose
details it has, never names or amounts, asked once before the run's guard goes on and kept
for that run only. Amazon's then skips the orders and product pages Il Conto has
([docs/adr/1329-the-extension-tells-a-run-what-il-conto-already-has.md](adr/1329-the-extension-tells-a-run-what-il-conto-already-has.md)).
A store's first export to Il Conto starts a week before the newest of its orders your Il
Conto has (its receipts' purchase days when Il Conto lists `import.known.dates`, else the day
it last got them), said on its row before it runs ("From Nov 27, a week before your newest
Amazon.ca order in Il Conto"); it reads everything only when Il Conto has none. A run for
files, a bank's first export when Il Conto has none of it, and the one after "Export
everything again" read everything (that one even before a first day you chose).
A run for Il Conto never ends complete before Il Conto took it: while Il Conto imports it says
"Sending to Il Conto…", and when sending fails, what it read is kept in this browser and its row says so, with "Send again", which sends the same
rows without running the site. Declaring `known` is approved as a domain is, and an update adding a kind waits
for your approval.
