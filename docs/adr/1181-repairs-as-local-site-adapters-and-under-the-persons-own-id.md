# ADR-1181: Repairs: a bundled or catalogue adapter's as `local.<site>`, someone else's under the person's own id

- Status: Proposed
- Date: 2026-11-30
- Decided with the user on 2026-11-30 (approach C of the AI adapters design, goal 2); the
  ids are the operator's calls in the design's "Decisions after the builder check"; the
  details below are the designer's call
- Builds on ADR-1002 (decision 6: a local adapter never takes a bundled adapter's id),
  ADR-1016 (the catalogue), ADR-1095 (waiting updates) and ADR-1180 (AI-built adapters)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for
  both repositories)

## Context

A repair of the person's own local adapter is a new version of it, waiting in "Waiting
updates" with a diff (design §5). But most adapters a person runs are not theirs: bundled
ones (`ilconto.<name>`), catalogue ones, or ones from someone's published repository. A
repaired copy can't take their ids: ADR-1002 keeps bundled ids for bundled code, and a
repository's ids are its author's, signed by their key.

## Decision

1. **A repair of the person's own local adapter** (origin `local` or `ai`, an id of theirs)
   is a new version of it (patch version raised), shown in "Waiting updates" with its diff
   and what it adds (ADR-1095 decision 2, as a catalogue update that widens); the approved
   version runs until the person approves.
2. **A repair of a bundled or catalogue adapter** makes a local adapter under
   **`local.<site>`** (`<site>` the original's id without its prefix, cut to an id: the
   same rule as `copyId`), with `repairs: {id, version}` naming the original. While the
   person keeps it, it takes the original's place for that site: the panel's "On this site"
   and the sources run it, and the original is listed as "Replaced by your repair". It is
   offered back as a fix: Publish (ADR-1182) or Submit (ADR-1183).
3. **When the original's official update arrives** (a bundled adapter in a new extension
   build, or a catalogue update), the extension runs the official one's check on the
   person's live page the next time they are on the site (the check of ADR-1180 decision
   5, recent window only) and asks "Il Conto's own fix arrived: keep it or your repair?",
   defaulting to the official one if its check passed. Choosing it removes `local.<site>`
   (its files saved as a zip first). A check that fails keeps the repair and says why.
4. **A repair of someone else's published adapter** is a local adapter under the person's
   own id (`<their prefix>.<site>`, the prefix the person chose when they set up publishing,
   ADR-1182, or `local.` before that), with `repairs: {repository, id, version}`; published,
   it goes to the person's repository under that id, never the original's. Its README names
   the original and its repository.
5. **The model gets the original as it is** (its files, its manifest, its failure as a
   masked shape, ADR-1136); the repair's manifest may not add hosts, writes or capabilities
   the original lacked unless the session saw them (ADR-1180 decision 4); what it adds
   shows at approval as an update's does.

## Alternatives considered

- **Repairing in place under the original's id:** a bundled id would then hold unreviewed
  code (ADR-1002 decision 6); a repository's id would hold code its key never signed.
- **Forking under `copy.<id>`** (the catalogue's "Copy as a new adapter"): a copy is the
  person's to change by hand; a repair says what it repairs and steps aside for the fix.

## Consequences

- A person never loses their repair to an update they didn't choose, and never keeps a
  repair after an official fix without being asked.
- Two adapters for one site exist for a while; the panel shows which runs.
- Revisit if repositories want to accept repairs back under their own id (that would be
  the author's Publish, from the person's Submit-like offer, not this ADR's).
