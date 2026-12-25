# ADR-1351: Update all waits for you to sign in

- Status: Accepted
- Date: 2026-12-11; amended 2026-12-19 (what the source running is doing, below) and 2026-12-24 (a step-up waits with its own words and Run again, below); a partial run waits for a page of its site to load, ADR-1005 decision 17 (2026-12-25), and so does a site check before any read, never as a sign-in (2026-12-25, later)
- The user's request (2026-12-11, through the coordinator): "for most of the sources we need
  to login. If the page doesn't bring me to the right tab and show me what's going on
  (including that it's waiting for me to login) then it won't work". The coordinator's six
  points shaped here; whether the others run meanwhile, the designer's call (they do)
- Builds on ADR-1005 (Update all), ADR-1041 (the shared source pages and their states),
  ADR-1350 (adding sources in one screen) and ADR-1002 decision 28 (a run copies the person's
  tab)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for
  both repositories)

## Context

A source whose site signed the person out ended Update all's run of it `signed_out`, with
"Sign in" and "Export again" on its line once the export was over. Most sources need a
sign-in, so an Update all left alone ended mostly signed out, and the person had to find each
site, sign in, and run each again.

## Decision

1. **Pause, don't end.** A source of Update all that ends signed out waits. Its sign-in page
   (the manifest's `sign_in_url`, else the source's page) opens in a tab, which comes to the
   front (`tabs.update` active, `windows.update` focused) when no other source waits before it;
   a second one opens behind, and comes to the front when the first is done. "Export now" on
   the person's own tab doesn't wait: it ends signed out as before.
2. **Said where the person is.** The panel's line and a strip at the top of that tab (the
   banner, `runner/sign-in-banner.js`) say "Waiting for you to sign in to <name> (2 of 6).
   Update all carries on by itself once you're in." Both offer "Skip this one" and "Stop".
   The banner is a content script in a closed shadow root: it reads nothing of the page, and
   tells the background only which button a real click pressed (`isTrusted`); the background
   hears it only from a waiting source's tab, top frame. Closing the tab skips the source.
3. **It carries on by itself.** Each time the sign-in tab loads a page of the adapter's hosts
   (`tabs.onUpdated`, `complete`; never on a timer), the source runs again from that tab, its
   own signed-in check deciding: still signed out, it waits on; else it runs to its end there.
   The run copies the tab as every run does (its session comes with it), the copy opening
   behind it so the person stays where they sign in. Meanwhile the other sources run, one at a
   time; a waiting source whose tab loaded goes before the next one queued.
4. **Warned, and ordered.** Before Update all starts, the panel says how many may ask ("1 of 3
   may ask you to sign in: it goes first, so you sign in at the start and can then leave
   it"): a source signed out last time, or with no tab of the person's open on its site. Those
   go first.
5. **One progress view.** Each source's line says its state in the shared words (waiting,
   running, "waiting · it needs you there to sign in", complete, skipped, failed), and a
   source waiting or running has "Go to its tab". "Stop" (beside Update all while it goes on)
   lets what runs end, skips what waits or is left, and starts nothing more.
6. **Tested.** `tests/browser/sign-in.e2e.mjs`, in both browsers, with the synthetic examples:
   the bank signed out, the broker and the store open; the bank goes first, its tab comes to
   the front with its banner, the others end meanwhile, a synthetic sign-in (the site's
   storage set, the page loaded again) lets it carry on, and all three end complete. Every
   wait there is on a condition.

## What is never captured or sent

The sign-in tab is the person's, not a run's: no guard rule, header capture or agent goes in
it, only the banner, which reads nothing. Of its loads the background looks only at the URL's
host, to check it against the adapter's hosts, and keeps nothing. Each try runs in a copy of
the tab under the guards exactly as they are (ADR-1002); a copy still signed out ends with
nothing read, and what ends is said and sent only as any run's is.

## Consequences

- An Update all may now last as long as the person takes to sign in; "Stop" ends it.
- Chrome stops an idle service worker. The panel's following of the export (its
  `export-state` every 700 ms) keeps it awake; with the panel closed, a long wait may be lost
  when the browser stops the worker (the export's state is the worker's memory), and Update
  all must be started again.
- A sign-in tab the extension opened stays open after its source is done.

## Amendment, 2026-12-19: what the source running is doing

The user's retest with one source (Wealthsimple) showed only "Exporting 1 of 1: Wealthsimple /
0 done · 1 to go / Stop" for minutes: nothing said whether anything happened. The pinned line
now says it, from what the runner already has:

1. **Under the line**, while a source runs (`#be-pinned-now`): what its adapter reads now
   (its latest `ctx.progress`: its `message`, else "step 3 of 7" from `done` and `total`,
   "opening the site" before any) and the day its run reads from; the rows it read so far
   (the runner's outputs, live) and how long its run has been running; and "Go to its tab",
   the run's own tab to the front. Its nodes stay while the same source runs and their words
   change only when they changed, so nothing flickers and a focused "Go to its tab" keeps its
   focus. Not a status region: its time changes each second.
2. **Waiting on the person, said in the status region once.** An adapter whose step waits
   for the person in the run's tab says so in its progress (`needs_you`: `sign_in`, `check`
   for a puzzle or a check the site shows, anything else for something else): the line says
   "It waits for you to sign in, in its tab" (or to answer the check, or for you), beside
   "Go to its tab". A run with no news (no progress, no new rows) for a minute says
   "Nothing new for a minute: if its tab shows a sign-in or a check, answer it there."
3. **A run's real times.** Each source's line keeps when its run began and ended
   (`started_at`, `ended_at`; each try of a source waiting for a sign-in is a run of its own),
   and its review batches carry them to an Il Conto that lists `import.run_times` in its
   capabilities, so its source run there lasts as long as the run did. Il Conto set both to
   the batch's arrival (every Wealthsimple run showed 0 s), and refuses fields it doesn't know
   (`ReviewBatch` denies unknown fields): until it takes them, none are sent.
4. **Tested.** `tests/browser/progress.e2e.mjs`, in both browsers: the Example Bank's site
   holds one answer, the line says its step, its day, its rows and its time, "Go to its tab"
   brings the run's tab to the front, and the lines go once it ended.

## Amendment, 2026-12-24: a step-up waits with its own words and Run again

The operator's Bitstamp run of 2026-12-24 (1.0.17, checked in its code and live): Bitstamp's
strong-authentication stop ended the run before any read, with the adapter's words of how to
confirm it on Bitstamp, but Export all took it for a sign-in. The line and the banner said
"Sign in to Bitstamp in this tab (1 of 1). Export all carries on by itself once you're in."
to someone signed in, in place of the adapter's instructions; and the wait could never end by
itself, as Bitstamp's confirmation is a dialog on the Transaction History page already loaded,
which loads no page. The coordinator's decision: no polling of Bitstamp; a "Run again".

1. **A step-up is said by its adapter.** Il Conto's runtime has no outcome for it, so the
   adapter ends signed out and says, by its last progress, `needs_you: "step_up"`, with its
   reason as its status's (Bitstamp's step-up and its 401 `sca-required`, and its check before
   reading more than 90 days back). Another signed-out end, and a refused session, stay
   sign-ins (`stepUpOf` in `runner/export-all.js`).
2. **It waits with its own words.** The source still waits (decision 1), on its run's tab or its
   page (never its sign-in page), but its line and its banner say "<name> needs you in its tab
   (1 of 2). <the adapter's reason>. Then press Run again." (`run_waiting_step_up`, the six
   languages), its shared reason none (the shared `needs_you` says "to sign in"), and the panel's
   home "Waiting for you to confirm it's you". A sign-in's wait is unchanged.
3. **Run again.** Its line (the panel's screen and the sources' rows) and its banner have "Run
   again" (`export-retry`; the banner's `retry`, heard only from that tab, as its other buttons):
   the source runs again from that tab at once, as a page load of its hosts would make it. A page
   load still does (decision 3); nothing polls. Asked again, it waits again, with what the new
   run said (a step-up still, or now a sign-in). Ended signed out on a step-up outside a wait
   (Export now), its line has "Export <name> again" and no "Sign in".
4. **Bitstamp's hour.** An ordinary page load of Bitstamp's renews its strong authentication's
   hour (`expiresAt` moved from sign-in plus 60 minutes to the last page load plus 60, the
   operator's check of 2026-12-24), so the adapter's "It lasts an hour" stays right, counted from
   the last page.
5. **Tested.** `tests/runner-export.test.mjs` (the wait's words, its banner's Run again, a retry
   from the line and the banner, the page load, a sign-in's wait unchanged),
   `tests/runner-export-page.test.mjs`, `tests/runner-panel-sources.test.mjs`,
   `tests/runner-sign-in-banner.test.mjs`, `tests/runner-background.test.mjs`,
   `tests/adapter-bitstamp.test.mjs` (its step-up's progress), and in both browsers
   `tests/browser/sign-in.e2e.mjs` (the banner walked: its words and Run again, pressed).

## Note, 2026-12-25: a wait for a page

ADR-1005 decision 17 adds a third kind of wait to this one: a partial run whose adapter names a
page of its site to load in the person's tab (Bitstamp's Transaction History, which lifts its
security check). It waits on that tab with the adapter's words and "Open <page>" on the line and
the banner (the banner's `open`, heard as its other buttons); the press loads that page there,
and the load runs the source again as decision 3's loads do. Skipped or stopped, it ends partial,
not skipped, as what it read was sent.

Later the same day (the operator's retest of 1.0.20): a run a site check stopped before it read
anything ends signed out, but its adapter names its page the same way (`needs_you: "page"`). It
waits for that page, not for a sign-in: this ADR's sign-in words ("Sign in to <name> in this
tab", `run_waiting_sign_in_here`) were wrong for it, the person being signed in. No sign-in tab
opens for it, and it waits whatever the destinations, as nothing was read. Skipped or stopped,
it is skipped, as a sign-in's wait is (ADR-1005 decision 17's later amendment).
