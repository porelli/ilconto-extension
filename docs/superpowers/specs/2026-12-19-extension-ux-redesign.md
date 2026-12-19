# The extension's popup, side panel and export: a redesign

- Status: accepted by the user 2026-12-19, with all three recommendations (see the end)
- Covers the popup, the side panel (and its copy in a tab, `runner/export.html`), a run's
  progress and result, settings and developer pages. Follows the 2026-12-11 usability review,
  whose fixes (three views, pinned progress, per-site notice) kept one stack of blocks.

## The problem, in the user's words

"The UI of the extension is so complex and confusing, mixing different providers and previous
results all together. This needs a full UX re-design." What they hit in today's runs:

1. **One panel, many subjects.** The tab's site ("On this site", "The extension doesn't run on
   this page"), every source, the last run of whichever site, and a previous run's blocked
   hosts, side by side. Wealthsimple's blocked list showed on another site; after Amazon.ca's
   run its ten blocked hosts were the main thing in the panel.
2. **No sign of life.** "Exporting 1 of 1: Wealthsimple / 0 done · 1 to go / Stop" for minutes.
3. **A code, and a false cause.** "Its site script said: secret_in_output.", with the routine
   blocked-hosts list right under it, which read as the reason it failed.
4. **No ending.** Nothing says "it worked, N new rows went to Il Conto, review them there".

## Principles

1. **One source at a time.** Every screen is about one source (a site script with its start
   page), named at the top. Nothing of another source or site is shown on it.
2. **Now, result, history.** A source's screen has three parts in that order: what it is doing
   now (or can do), what its last run sent and where to review it, and its past runs, folded.
3. **Nothing from another site here.** The popup is about the tab it opened over; the panel
   follows the tab's source, or the source running. Blocked hosts and network details belong
   to a run, and live in that source's history.
4. **Counts here, rows in Il Conto.** The extension says how many and links; reviewing,
   mapping and fixing happen in Il Conto. No product or transaction row is shown here.
5. **One main action per screen**, plain words first, technical words folded; settings and
   developer pages are pages of their own, never in the run's way.

## The screens

Mock-ups at the panel's width (360 px, holding at 320 px): `[ ]` a button, `( )` a quiet one,
`▸` a fold, `‹` back.

### Popup: over a supported site

```
 Il Conto                     Connected
 ─────────────────────────────────────
 Wealthsimple
 Last update: today 10:42 · 3 new rows
 [ Update Wealthsimple ]
 ( Open the panel )        Pause here ▾
```

A site that isn't a source yet: "Wealthsimple isn't one of your sources" with
`[ Add and update ]` (open question 2). While it runs, the button becomes the live line
("Reading activity since 12 Dec · 41 rows · 1:20") and "Open the panel".

### Popup: on a page it doesn't run on, and not connected

```
 Il Conto                     Connected
 Nothing to do on this page.
 Your sources: 6 · 1 needs you
 [ Open the panel ]
 ─────────────────────────────────────
 Il Conto                 Not connected
 Connect to your Il Conto first.
 [ Set up ]        (Settings › Your Il Conto)
```

No pause controls, domains or another site's run on a page it doesn't run on.

### Side panel: home (all sources)

```
 Il Conto            Connected  ⚙  ◐
 ─────────────────────────────────────
 1 update waits for approval  (Review)
 Your sources
  ● Wealthsimple    running · 1:20   ›
  ! TD EasyWeb      sign in needed   ›
  ✓ Amazon.ca       today · 12 new   ›
  ✗ Costco          failed today     ›
  ✓ Tangerine       2 days ago       ›
 [ Update all ]        ( Add sources )
```

One line per source, its state with an icon and a word (never colour alone); each opens that
source's screen. The panel opens on the tab's source when it has one, else here; during Update
all it opens on the source running (or waiting on you). `⚙` is Settings.

### Side panel: a run going on

```
 ‹ All sources                    2 of 5
 Wealthsimple
 ─────────────────────────────────────
 Now
  Reading TFSA activity since 12 Dec
  41 rows so far · 1 min 20 s
  (Go to its tab)                (Stop)
 ─────────────────────────────────────
 Last time: 17 Dec · 3 new rows     ›
```

The live line is the in-flight progress fix (what it reads now, from which day, rows, elapsed,
"Go to its tab"), announced when its words change, never each second. A run in the person's
own tab (the adapter flag) adds "Reading in your tab, keep it open". "2 of 5" only in Update all.

### Side panel: waiting on you

```
 ‹ All sources                    3 of 5
 TD EasyWeb
 ─────────────────────────────────────
 Now: waiting for you
  Sign in to TD EasyWeb in its tab.
  The others carry on meanwhile.
  [ Go to its tab ]   (Skip this one)
                                 (Stop)
```

The same for a site's own check ("Answer TD's security question in its tab") and for a run
with no news for a minute ("Nothing new for 1 min: look at its tab"). The banner on the site
says the same words. The sign-in tab is the person's: Il Conto reads nothing there (ADR-1351).

### Side panel: done

```
 ‹ All sources
 Amazon.ca
 ─────────────────────────────────────
 ✓ Sent to Il Conto, today 10:42
   12 new receipts · 30 already there
   2 wait for you in Il Conto
   [ Review in Il Conto ]
 Blocked as usual: 10 hosts         ›
 ─────────────────────────────────────
 (Update now)                History  ›
```

"Review in Il Conto" opens this run's import (transactions) or its receipts in the Inbox. The
blocked line is one muted line under the result, folded; a host blocked that the site script
doesn't list as known would be one warning line instead ("1 unexpected host blocked"). Saved
files say "Saved 2 files" with "Show in downloads". A first run of a store says before it
starts: "Starts from your newest Amazon.ca receipt in Il Conto, 12 Nov".

### Side panel: failed

```
 ‹ All sources
 Costco
 ─────────────────────────────────────
 ✗ Stopped to protect your sign-in
   Costco's site script picked up a sign-
   in token with your data, so nothing
   was sent. Its maintainers must fix it.
   [ Report ]          ( Try again )
   In Il Conto's history too.  (Open)
 ▸ Technical details
 Blocked as usual: 6 hosts          ›
```

Every reason code (`activity_reason_*`, a site that changed, signed out, Il Conto not
answering) gets one plain sentence and what to do; the code moves under "Technical details".
"Report" opens the maintainers' prefilled report (as "Report it" does for a changed site) only
when pressed. The blocked hosts stay below and say "as usual", so they don't read as the cause.
The failed run is sent to Il Conto (the in-flight fix), so Il Conto's history agrees.

### History, by source

```
 ‹ Amazon.ca · History
 Today 10:42   ✓ 12 new · 2 to review ▾
   Review in Il Conto
   Network ▸ allowed 4 · blocked 10 (as usual)
 17 Dec 08:10  ✗ Il Conto didn't answer▸
 12 Dec 21:03  ✓ 4 new                ▸
 Details of the site script           ›
```

Each run of this source only: its result, its network (allowed, not contacted, blocked, the
site script's own requests, "Who owns it?"), its notice. While browsing the source's site, its
tab's live domains (ADR-1021) are the top entry, "This tab now", folded.

### Settings (one page in a tab, `⚙`)

```
 Settings: Your Il Conto · Sources · Updating · Pause · Catalogue · Look
 Your Il Conto
  Address  [ money.example.com        ]  Connects to https://money.example.com
  [ Connect ]
```

**Your Il Conto:** connect (a bare host taken as https, said under the field), the code to
approve, this browser's name, Disconnect. **Sources:** Add sources (search, country, type, the
ticked guesses, start page, first day), remove with Undo, start pages, "Export everything
again" (confirmed). **Updating:** to Il Conto and/or files. **Pause:** this site or everywhere,
for how long, Resume. **Catalogue:** updates waiting, repositories by address and key.
**Look:** theme; languages follow the browser.

### Developer pages (Settings › "For developers", and site scripts' Details)

The site scripts page with its filter, each one's Details (domains, writes, capabilities, code,
SHA-256), local site scripts and the user-scripts setup, building and repairing with Il Conto's
AI (its switch, the build page), publishing, submitting to Il Conto, "Copy as a new site
script", the extension's build id. Unchanged in what they do; out of the popup and panel except
"Details of the site script" in a source's history and "Repair this site script" on a run that
ended as a changed site (AI on).

## Where each of today's jobs goes

| Today | Where |
|---|---|
| "Reload the extension" (stale build) | first on every surface, as now |
| Pause on this site / everywhere, Resume | popup "Pause here ▾"; Settings › Pause; panel: a source's screen, when paused |
| Last run's notice (blocked hosts); this tab's live domains (ADR-1021) | that source's result line and history only; "This tab now" in its history |
| "On this site": its site scripts, Export now, Add as a source | popup and the source's screen: Update / Add and update |
| Add every supported site open in this window | Settings › Sources › Add sources, ticked |
| Several site scripts for one site | the source's screen names which; a choice in its menu |
| Build one / Repair / replaced by your repair / keep the fix | source's screen (AI on); build page in developer pages |
| Updates waiting (and the toolbar badge) | panel home line, badge, Settings › Catalogue |
| Getting started, connection chip | home's chip; first-run home shows the three steps |
| Sources list, Sign in, Details, Run, Remove, Select, Undo | home (state, open); source screen (Update, Sign in); Settings › Sources (remove, Undo, start page) |
| Export everything again | Settings › Sources and the site script's Details |
| Update all, its boxes, "may ask you to sign in" | home's button; boxes in Settings › Updating, said under the button |
| Pinned progress (Go to its tab, Skip, Stop); results (what Il Conto did, Inbox, Save files) | the running source's screen, "n of m" in its header; the source's result |
| Network view, Who owns it?, certificates | the source's history, per run |
| Sources page in a tab (`⇪`) | the same panel in a tab |
| Catalogue (`☰`), site scripts (`⚙` today), theme `◐`, build id | Settings › Catalogue, developer pages; `◐` stays in the header; build id in developer pages |

## What's needed from Il Conto

1. **A link to what a run sent.** The answer to a review batch (`/api/v1/import/review-batches`)
   and to a receipts file names the import run it made (its id and the web page to review it,
   e.g. the import's page), so "Review in Il Conto" lands on that run, not a generic list.
2. **A run's counts in that answer:** new, already there, waiting for review, waiting for an
   account mapping, refused (receipts: new, updated, in the Inbox, refused), the numbers the
   result line shows.
3. **Failed and empty runs kept:** a run with no rows, its end and reason code, its start and
   end (`import.run_times`, on `fix/export-progress`), shown in the source's history in Il
   Conto too.
4. **A store's newest receipt date** in `/api/v1/import/known` (or beside it), for "Starts from
   your newest receipt".
5. **The shared source pages** (`@ilconto/source-pages`) letting the extension drop the row lines
   that say nothing here (the 2026-12-11 review's cause 5), with a new pin.

## Build order

1. **Land the fixes in flight** as they are (bare host, own-tab runs, the live line, plain
   failures with Report and "Blocked as usual", failed runs to Il Conto, a store's first run
   from its newest receipt): the design reuses all of them.
2. **The panel by source:** home and the source's screen; notices and network per source,
   shown only there. No Il Conto change.
3. **The popup on the tab only**, its three states.
4. **Il Conto's link and counts** (items 1 to 4 above), then "Review in Il Conto".
5. **Settings page**; the sources page in a tab becomes the panel in a tab; developer pages
   grouped.

In every step, not at the end: each new string in the six languages (drafts in
`_unreviewed.json`, ADR-1096), the usability harness's states redrawn, axe at WCAG 2.2 AA,
keyboard and focus, 320 px.

## Constraints kept

The guard holds every run; the blocked-host notice moves, it isn't dropped (ADR-1002, ADR-1037).
Sign-in pages are the person's: nothing is captured there, only the banner (ADR-1351). No
downloaded code: site scripts come with the release, only recipes download (ADR-1358), and
nothing here adds a way to fetch code. Product and transaction data stays in Il Conto. One
status region per screen; states in words and icons, never colour alone.

## Open questions for the user (answered 2026-12-19: all three recommendations taken)

1. **After a normal run, show blocked hosts at all?** Recommended: one muted "Blocked as usual:
   N hosts" line, folded; a warning line only for a host the site script doesn't expect.
2. **A supported site that isn't a source yet:** recommended: one button "Add and update" (it
   becomes a source and runs now), with "Just this once" as a quiet choice.
3. **Update all in the popup too?** Recommended: no. The popup stays about the tab; Update all
   is the panel home's one main button, one click from "Open the panel".
