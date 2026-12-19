# ADR-1351: Update all waits for you to sign in

- Status: Accepted
- Date: 2026-12-11; amended 2026-12-19 (what the source running is doing, below)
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
