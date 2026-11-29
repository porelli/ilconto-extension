# ADR-1095: Details that say what an adapter does first, waiting updates shown, the side panel in order of use

- Status: Accepted
- Date: 2026-11-29
- Decided with the user on 2026-11-29: designs B, C and D of the usability assessment
  (`docs/usability/2026-11-29-extension-usability-assessment.md`, findings 17 to 20), approved
  as proposed; design A was replaced by ADR-1096
- Amends ADR-1002 (decision 15, an adapter's Details page; decision 28, "On this site"),
  ADR-1005 (the sources page: Update all, a source's Run, the connection to Il Conto) and
  ADR-1016 (the catalogue: an update that waits for approval)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for
  both repositories)

## Context

The usability assessment of 2026-11-29 ranked four large findings, each with a design for the
user to approve: an adapter's Details page opened on who made it and two SHA-256s, its last run
after 180 lines of its code (17, design B); a catalogue update that asks for more waited for
approval only on the catalogue page, said nowhere a person looks (18, design C); a source's Run
sent where Update all's boxes, further down, said (19), and the side panel opened on two
blocks named "On this site", with the connection to Il Conto last (20, design D). The user
approved B, C and D on 2026-11-29.

## Decision

Decided with the user on 2026-11-29 (the designs); the details below are the designer's call.

1. **B. The Details page says what the adapter does first.** At the top, "What it does": what
   it reads and from which institutions, reaching only its <n> domains; what it may send (or
   that it sends nothing, it only reads); what it needs your trust for. Then its last run in
   one line (when, how it ended, its counts) with a link down to that run's domains. Then "On
   this page", a list of links to each section, then the sections as they were (domains, third
   parties, known blocked hosts and page writes, what it may send and do, what it produces),
   its last run and its exports. Who made it and the SHA-256s of its files move down beside its
   code, and the code is folded ("Show its <n> lines"), its Copy button outside the fold. With
   the code folded the page fits one 1280x800 screen; at 320 px what it reaches and produces
   comes first.
2. **C. An update that waits for approval is said where a person looks.** The background
   answers the catalogue entries whose update waits for approval (`updates-waiting`, from
   `catalogue.waiting()`, known as a repository is refreshed). The popup (right after the
   pause: like it, a state to act on), the side panel (at its top) and the adapter's own
   Details page (its own update only) say "1 update waits for your approval" (or how many, by
   name) with "Review" (`runner/waiting-ui.js`), which opens the catalogue page at the first
   one's approval, its approve button focused (`catalogue.html?repository=<id>&review=<id>`).
   The block follows the catalogue's storage, so it goes once the update is approved. The
   toolbar badge shows the count ("9+" past nine), after a pause's "off" and an unseen
   notice's "!", which keep their place; a number, not a dot, so it can't be read as the
   notice's mark, and the title says it in words. An update's approval already listed what it
   adds first.
3. **D. The side panel in the order of use.** One "On this site" block: the pause on the tab's
   site and its notice, "Export this site" (its adapters, Export now, Add as a source) and the
   tab's domains. Then, until the extension is connected, "Your Il Conto" right under it; once
   connected, one line at the panel's foot, "Connected to <address>", with Disconnect. Then the
   sources, then Update all with its two boxes under the list it updates, then Network. Each
   source row's Run opens its own small menu, "To Il Conto" and "Save files" (in the shared
   pages' words; To Il Conto off, saying why, until connected): nothing runs until one is
   chosen, so the row says where it sends before it runs. "Export <source> again" under a
   progress line sends where that export sent. The sources page (`runner/export.html`), which
   shares the code, has the same Run menu and the same foot.

## Consequences

- The usability tasks these change were measured again (the assessment's "Designs B, C and D,
  and the word tables" section).
- The popup and the panel ask the background for the waiting updates as they open; nothing is
  fetched for it (the count is what the last refresh found).
- A source's Run is two presses now (Run, then where); in exchange the destination is never a
  surprise, and Update all's boxes only say where Update all sends.
