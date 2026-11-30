# ADR-1185: Site-check etiquette while building and checking: stop on robot checks, few paced requests, a recent window only

- Status: Proposed
- Date: 2026-11-30
- Decided with the user on 2026-11-30 (approach C of the AI adapters design, §4 "Site
  checks", and its anti-goal "building or repairing trips a site's robot checks"); the
  details below are the designer's call
- Builds on ADR-1002 (runs, their guard and how a run stops), ADR-1180 (the check before
  saving) and Il Conto's ADR-1135 (12 steps per build)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for
  both repositories)

## Context

On 2026-11-29 the operator tripped AliExpress's slider by reading a whole history again and
again while debugging. A build loop reads a site repeatedly by nature; it must cost the site
less than a person browsing.

## Decision

1. **Learn from what is loaded.** A build starts from what the page already loaded and the
   requests already seen; it reads nothing on its own before the first step.
2. **At most one more read per step**: a model's `look` (ADR-1135) is one GET, of a page or
   an answer, on the build's hosts, made in the site's tab with the person's session, and
   only after **5 seconds** since the build's previous request to the site (paced). A step
   never follows links or pages on its own.
3. **The check reads a recent window**: a check run (ADR-1180 decision 5) runs with `since`
   four weeks back (`CHECK_WINDOW_DAYS = 28`), whatever the adapter's harness or the source
   says, and at most one check run per step; a repair's check too. The person's first real
   export after approval reads as the source says.
4. **A robot check, rate limit or "busy" answer stops the build**, as it stops a run: a
   429 or 503, a known bot-check page or script (the run's detection, ADR-1002), or a
   redirect to a sign-in page. The build page says what happened, keeps the draft so far,
   and offers to continue later; it never retries on its own.
5. **Per site, at most three builds a day** in the extension (on top of Il Conto's daily
   limit per person, ADR-1135), counted locally, so a person debugging doesn't hammer one
   site.

## Alternatives considered

- **Letting the model page through the history:** the AliExpress slider.
- **No pacing, relying on the step limit:** 12 requests in a few seconds look like a bot.

## Consequences

- Some sites take more than one sitting to build for.
- An adapter checked on four weeks may fail on older pages; its first export says so as
  any run does, and a repair follows.
