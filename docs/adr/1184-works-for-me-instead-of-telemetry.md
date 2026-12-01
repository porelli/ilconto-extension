# ADR-1184: "Works for me" instead of telemetry

- Status: Proposed
- Date: 2026-11-30
- Decided with the user on 2026-11-30 (approach C of the AI adapters design; no telemetry,
  its non-goal); "Works for me" is the operator's call in the design; the details below are
  the designer's call
- Builds on ADR-1182 (published repositories) and ADR-1183 (Submit)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for
  both repositories)

## Context

Whether an adapter "proves itself" before it is submitted (design §6) could be counted from
runs, but that is telemetry, which the project never does (CLAUDE.md, "no telemetry").

## Decision

1. **An optional button, never automatic.** On an adapter from a repository other than Il
   Conto's catalogue, after a run that ended well, its Details page and the run's notice
   offer "Works for me". Nothing is sent unless the person presses it, each time.
2. **What it opens:** the repository's own feedback address, if its index names one
   (`feedback`: an `https` address of an issue tracker; for a GitHub repository, a prefilled
   new issue or the adapter's "works for me" issue to react to), in a normal tab of the
   person's browser, with the adapter's id and version and nothing else (no run's counts,
   dates, domains or browser). The person submits it there, as themselves, or doesn't.
   A repository without `feedback` shows no button.
3. **Publishing (ADR-1182) may set `feedback`;** with GitHub it defaults to the
   repository's issues. Submit (ADR-1183) quotes the issue's count, as read by the
   maintainer, never by the extension.

## Alternatives considered

- **Counting runs:** telemetry, the non-goal.
- **An anonymous counter of the project's:** a server and a cloud dependency of the
  project's, and still telemetry.

## Consequences

- Authors and maintainers get a weak, honest signal from people who chose to give it.
- Folder repositories without an issue tracker get no signal; their authors can name one.

## As built (milestone 2, 2026-12-01; the designer's calls)

- **Where it shows:** the adapter's Details page, in its last run's line at the top, after a
  run that ended `complete` or `partial`, for an adapter of someone's repository still added
  whose verified index names an https `feedback` (Il Conto's index schema carries it since
  its task I-4); Il Conto's own catalogue's adapters get none. The run's notice in the popup
  and the panel is about what the guard blocked, so it doesn't carry it.
- **What it opens:** for a GitHub repository's issues (`https://github.com/<owner>/<repo>/issues`),
  a new issue whose title is "Works for me: <id> <version>" and whose text is "<id>
  <version>", nothing else; any other address as it is, with nothing added. It opens with
  `tabs.create` on the press only; nothing is fetched for it (`catalogue.worksFor` reads the
  stored listing).
- **Publishing sets it** on the publishing page (https only, or none); signing in to GitHub
  sets the repository's issues when none is set.
