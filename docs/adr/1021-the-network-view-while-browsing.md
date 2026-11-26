# ADR-1021: The network view while browsing

- Status: Proposed
- Date: 2026-11-26
- Builds on ADR-1002 (the runner in the extension: decisions 3, 13, 14 and 17, the guard, the pause, a run's domains and "Who owns it?"); stream E-2 of Il Conto's `docs/superpowers/plans/2026-11-26-sources-purchases-figures-navigation.md`, the sources-and-purchases design's goal 8 and §3 ("The network view"), the extension's browsing half (the adapter's own requests are E-3's, ADR-1037)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for both repositories)

## Context

The user expected the extension to "show live which domains a tab contacts, whether each is
allowed, and what is being looked up, as Ghostery does" (the sources-and-purchases design,
2026-11-25). ADR-1002's decision 14 records domains only while an adapter runs. The design's
goal 8 makes the network view a trust feature, always on for supported sites: while the person
browses, as well as during runs, the domains contacted, whether each is allowed and what was
blocked. Its non-goal stands: the extension is no tracker blocker, and outside a run nothing is
blocked; the list only explains.

What the browsers let an extension see (checked in Chromium 145 and Firefox 153, as ADR-1002's
context): `webRequest`'s observing listeners see a request only to a host the extension may
reach (in Chrome, only when it may reach the page that sent it too); the page's own resource
timing lists every host its document reached, blocked or not, without the method. The
extension may reach the bundled adapters' hosts and the ones a person approved for a local or
catalogue adapter, nothing else, and this stream adds no permission.

## Decision

1. **Where.** A tab is watched while it is on a supported site: a page whose host the pause's
   `siteFor` places in a site with at least one installed adapter (an adapter's institutions'
   domains or its hosts; a site only a pre-runner content script knows isn't one). The same
   definition as the pause's (ADR-1002, decision 13), so every site that is recorded can be
   paused. **A paused site records nothing**: no record is begun or kept on it, a pause clears
   the records of its tabs, and the watcher isn't put into its pages.

2. **What is recorded, per tab** (`runner/activity.js`, `createBrowsing`, driven by
   `runner/background.js`): each host the tab reached, with its status, its counts (reads,
   writes, method not seen) and its first and last time. **Allowed**: one of the site's
   adapters' hosts (`hosts`, `*.` patterns as the guard holds them); for a request the guard
   holds, the running adapter's hosts only, as the guard allows no other. **Outside the list**:
   any other host, from the page's timing; not blocked, and the row says so. **Blocked**: a
   request the guard holds, as the guard's own scope says (`covered`: the run's tab, and what the
   institution's pages start in any tab but those open when the run began), that failed with the
   guard's errors (`onErrorOccurred`), and the page's timing's hosts outside the running
   adapter's list in a page the guard holds. Nothing in a tab the guard leaves out is blocked,
   whatever fails there (another extension, the page's own abort, the network). **One source per
   host**: `webRequest` sees a request only when the extension may reach its host (in Chrome, and
   the page that sent it too), so for each page and host the record asks once
   (`permissions.contains` for both, kept in the record's `sources`) and from then on counts that
   host's requests from that page from `webRequest` alone (by method, from `onResponseStarted`,
   `onBeforeRedirect` and `onErrorOccurred`, observing listeners, never `blocking`) or from the
   page's timing alone (method not seen), never both and never one then the other. Loads the
   browser's cache answered count from either source, as the page's timing has them. The
   adapters' hosts, institutions, host purposes and third parties are kept with the record, so
   each domain says what it is as a run's does (`classify`: "Example Bank's own
   site", a host's purpose, "One of <adapter>'s domains" naming the adapter that lists it, or
   "Not one of this adapter's domains; not in a known list"). **Nothing else**: no path, query,
   body or header, for the page's requests as for a run's (ADR-1002, decision 14); at most 200
   domains per tab.

3. **The watcher** (`runner/watch.js`): put by the background into the top frame of a
   supported site's page once it has loaded (`scripting.executeScript` in Chrome,
   `tabs.executeScript` in Firefox: the runner's existing permissions on the hosts the
   extension may reach; once per page), it reads the page's navigation and resource timing (a
   `PerformanceObserver`, buffered, so what loaded before it went in counts too) and tells the
   background each host's first and last time and count, every 500 ms at most while they
   change. Hosts, times and counts only. When the page's resource timing buffer already holds
   250 entries as it goes in (the default size, past which the browser drops entries), it says so,
   and the tab's view says that domains reached early may be missing. The background takes its
   message only from a tab's top frame of this extension, and keeps only well-formed hosts with numeric times and counts. No
   manifest gains a content script, a permission or a web-accessible file (a test pins the
   permissions).

4. **Kept per tab while open, nothing past the session.** The records live in
   `storage.session` (`ilconto.browsing`), written at most every 500 ms: they survive Chrome's
   service worker stopping, never the browser closing. A tab's record goes when it leaves the
   site (a page off it, by navigation or redirect) or closes; a background that starts again
   drops the records of tabs that closed and watches the open ones again. Going to another page
   of the same site keeps it; another supported site begins a new one.

5. **Shown live in the popup and the side panel** (`runner/activity-ui.js`, `createTabUi`,
   `mountTab`): "This tab's domains", a summary line (a status: the site, since when, the three
   counts) and three groups with their counts, **Allowed**, **Outside the list** ("Not blocked:
   outside a run the list only explains") and **Blocked**, as a run's are drawn (headings,
   named lists, rows that wrap at 340px), and the note that domains may be missing when the
   watcher found the page's timing full. The popup shows the active tab, above the last run's
   domains; the side panel follows the window's active tab (never its own), above its views.
   Both ask the background once per tab (`browsing-state`: the site, whether a pause holds,
   the record) and then follow `storage.session`, so the view is live; drawn again only when it
   changed, the focus kept. With nothing to show they say why, with the fix: not a supported
   site (the adapters page lists the sites), paused there (resume to see the domains), or
   nothing yet. **"Who owns it?"** on every row, on request only, is ADR-1002's RDAP lookup
   (decision 17: once asked, the person's consent, the domain alone sent, never during a run);
   this amends decision 14's "the popup looks nothing up" for this section only.

## Alternatives considered

- **`webRequest` alone.** It never sees the hosts outside the list (the extension may not reach
  them), which are the point of the view. The page's timing is the only source for them that
  needs no new permission.
- **Asking for every host (`<all_urls>`) to see them all in `webRequest`.** A broad permission
  for an explanation: refused by the plan ("no new permission beyond the adapters' hosts").
- **A registered content script** (as `runner/injection.js` registers the pre-runner ones).
  Its matches would have to follow every adapter added or removed as well as the pause;
  injecting per page once it loaded needs nothing new, and the pause's check is the background's
  own at that moment.
- **Keeping records in `storage.local`**, as runs are. A tab's domains are of the moment;
  `storage.session` forgets them with the browser, as the design asks.
- **Blocking outside the list while browsing.** The design's non-goal: the extension isn't a
  tracker blocker, and blocking a bank's own pages would break them.

## Consequences

- The person sees, live and without a run, every host a supported site's page reaches, which of
  them its adapters list, and that nothing is blocked; during a run each tab the guard holds says
  what it blocked, and the person's own tabs, which it leaves out, say nothing is.
- A supported page gets one more isolated-world script while not paused. It reads only the
  page's timing.
- The background observes every request (`<all_urls>`, not blocking); it keeps only those of a
  watched tab.

## Known limits

- The page's timing covers the top document: requests of frames from another origin, workers
  and `sendBeacon` may be missing, and their method is never seen.
- The watcher goes in once the page has loaded, and reads what loaded before from the page's
  timing buffer. A page past 250 resources drops the earliest from it (said in the view, as
  above); a page that shrank the buffer (`setResourceTimingBufferSize`) or emptied it
  (`clearResourceTimings`) before the watcher went in hides those hosts, and that can't be told.
  From the watcher's arrival on, its observer sees every entry, whatever the buffer holds.
- A redirect's later hops are not in the page's timing (an entry names the first URL): a host
  only a redirect reached, the extension may not reach, is missing.
- In a tab the guard holds, a request another extension refused is counted as blocked, as the
  guard's own record counts it: the browsers give both the same error.
- The source of a page's host is chosen once per tab record: a host permission granted or taken
  later counts from the next record (another site, or the tab closed and opened again).
- Without a known list of domains' owners (ADR-1002, decision 14), a host outside the list says
  only that; "Who owns it?" asks its registry.
- A site's institution domain the extension may not reach (no host permission) can't get the
  watcher; its page shows nothing but what `webRequest` sees of the listed hosts.
