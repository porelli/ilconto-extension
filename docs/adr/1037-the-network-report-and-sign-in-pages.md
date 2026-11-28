# ADR-1037: The extension's network report and sign-in pages

- Status: Proposed
- Date: 2026-11-27
- Builds on ADR-1002 (the runner in the extension: decision 14, a run's domains; decision 17, the Network section and "Who owns it?"), ADR-1005 (Export all, Export to Il Conto) and ADR-1021 (the network view while browsing); stream E-3 of Il Conto's `docs/superpowers/plans/2026-11-26-sources-purchases-figures-navigation.md`, the sources-and-purchases design's step 7 (the extension's half) and the user's feedback on the network view of 2026-11-27 (Il Conto's `docs/superpowers/notes/2026-11-27-adapter-statements-holdings-and-network-view.md` §5); Il Conto's ADR-1031 (the network report kept with the run) and ADR-1015 (`sign_in_url`)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for both repositories)

## Context

A run's domains (ADR-1002, decision 14) say which hosts the run reached, didn't reach and the
guard blocked, by host only: the guard holds the whole run and can't tell the page's requests
from the adapter's. The sources design (§3) asks for more, in every runner alike: the
adapter's own requests (`ctx.fetch` and downloads) by method, host and path, with their status
and size, never a query value, a body, a header or a token; live as the run goes; and kept
with the run in Il Conto, so "what did it contact?" can be answered later. Il Conto's S-5
(ADR-1031) gave the runtime `Host.network.requested`, the report's model (`RunDomains`) and
the import API's room for the extension's report: a `network_report` field on the review
batches and the grants, and `PUT /api/v1/source-runs/{id}/network` for a run whose outputs
went as a receipts file.

The user found the network view "very messy and difficult to understand. Things are not
clearly separated and it's hard to understand what's happening, what domains are contacted,
what's not, it's all condensed without clear division coloring or signal": runs one after the
other as paragraphs, the groups as headings with explanations under them, every domain and
"Who owns it?" in the same weight. The note's §5 lists the fix, binding for Il Conto's view
(S-5) and the extension's (this one), one design for both.

"Sign in" on the export page opened the page a source's runs start on, often a bank's
marketing page rather than its sign-in. S-3 (ADR-1015) added the manifest's optional
`sign_in_url`, an https page on one of `hosts`.

The pin: the runtime with `Host.network.requested` and `sign_in_url` is on two of Il Conto's
branches not yet on its main (`sp/s-5`, `sp/s-3`). This stream pins a local merge of the two
(`wip/sp-e-3-pin`, `4138d1ea5`); the close-out re-pins to Il Conto's main once both are merged
(the plan's §0.1 pins to main otherwise).

## Decision

1. **The runner records the adapter's own requests** (`runner/activity.js`'s recorder,
   `requested`) **as the background brokered them** (`runner/runs.js`, `OPS.fetch` and
   `OPS.download`): each one the background sent for the adapter, answered or failed, by its
   kind (`fetch`, `download`), method, host, path, status and size (the agent's answer's), and
   when. Never by the realm's word: a local adapter shares its realm with the runtime, and could
   post requests it never made, or none. The runtime's word (`Host.network.requested`, passed
   by the realm's Host as a `requested` message, `runner/host.js`) only says which of a
   brokered request's path segments held a token the adapter read (only the runtime keeps
   those): the first brokered request of its kind, method and host whose path it names, each of
   its segments as sent or `{withheld}` (or the whole path `/{withheld}`), takes those
   segments withheld; a message naming no brokered request is dropped, and a brokered request
   the runtime never told of is kept as the run ends. So the realm can withhold more, never add
   or hide a request. **Checked again**, as Il Conto's runners do
   (`domains::Activity::requested`): a host of the manifest's, a method of upper-case letters,
   a path from `/` cut before its query and fragment, each segment holding a header the run
   captured (`runner/capture.js`'s `holds`: the value, the credential after its scheme, either
   in base64 or base64url, at least 8 characters, case aside, as written or percent-decoded)
   withheld, the whole path when one spans segments (`/{withheld}`), then at most 512
   characters (a longer one cut, ending with `…`). Withheld first, then cut: a short secret's
   segment grows into `{withheld}`, so a path cut first could grow past 512, which Il Conto's
   `RunDomains::check` refuses, the whole report with it. A status outside 100 to 599 is none,
   and a size only with a status. At most 500 a run, the rest counted. A download's status is
   the agent's when it gives one (it fails anything but a 200), else 200.

2. **What the runtime refused counts as blocked.** A `ctx.fetch` to a host the manifest
   doesn't declare never leaves: the guard never sees it. The runtime tells of it
   (`Host.network.refused`, a `refused` message), and the recorder counts it among the blocked
   domains by its method, as Il Conto's apps' runner does (ADR-1031's test: "a run contacting
   an undeclared host shows it blocked"). Only the runtime knows of these (the background never
   saw them), and a word of one can only add a blocked domain, never hide a request that went
   out.

3. **The record keeps them** with the domains (`storage.local`, ADR-1002's key), and how the
   run ended (`outcome`, `reason`), hosts past 200 in a list counted (`more`, the page's
   timing's blocked hosts past the cap too, once each); the run's report
   (`runner/runs.js`) carries the record as it ended (`network`).

4. **The export sends the run's report** (`runner/export-all.js`, `runner/ilconto.js`): the
   record as Il Conto's `RunDomains` (`activity.report`: contacted, not contacted and blocked
   with what each host is in Il Conto's terms, `known` with its note, `host_purpose`,
   `institution`, `third_party`, `declared`, `other`; the manifest's hosts as `allowed`; the
   requests; nothing Il Conto's model hasn't, no certificate), **once a run**, with its first
   data: as `network_report` on its first review batch, else on its grants, else after its
   receipts file. A source's batches name one export (`export`, a new UUID each time a source is
   exported, ADR-0996), so Il Conto makes them one source run, which keeps the report; the
   grants and the receipts files go with the adapter's provenance and run source too (the
   grants' body, the receipts file's query, as Il Conto's remote browser sends them), and with
   the records' run (`with_run`) when the batch made one. When the batch held its records for
   account mapping (no run for the grants to come with), the grants are a source run of their
   own, without the report: the run history shows the requests once. A receipts file has no
   room for a report: when nothing before it carried it, it goes after the file,
   `PUT /api/v1/source-runs/{run_id}/network` with the file's run. **A report Il Conto wouldn't
   keep doesn't fail the export**: a batch or the grants refused for their `network_report`
   (Il Conto's 400 naming that field, `ServerError.field`) go again without it, a refused `PUT`
   is caught, and the source's line says "its network report not kept" and why; any other
   refusal still fails that source's send.

5. **The view** (`runner/activity-ui.js`, `sidepanel/panel.css`; the popup, the side panel,
   the adapters page, the Details page and the export page), the user's points of 2026-11-27:
   - **each run a card**: a header with the source (a link to its Details page), when it ran
     and how it ended (Complete, Partial, Signed out, Site changed, Skipped, Failed with its
     reason in plain words and what to do next, never the runtime's code: "Failed: the adapter
     asked for a domain its manifest doesn't list, and was stopped: its author needs to update
     it"; a code it doesn't know says to run it again and, if it fails again, that its author
     needs to update it; or Running); the export page's and the side panel's Network section a card per
     run, its heading the source's name;
   - **one line of three counts**, Contacted in green, Not contacted in grey, Blocked in red,
     each with an icon as well as its colour (never colour alone), and how many blocked domains
     had a write; a status, not announced at each change while the run goes on;
   - **the adapter's own requests apart**: "GET bank.example/accounts · 200 · 2.1 kB", a
     download and a failure said, those past the cap counted;
   - **every request by domain in three boxes** (columns where there is room, stacked in the
     popup), each with its tone and icon; each domain with what it is in one line; a write a
     badge of its own ("1 write", "1 write blocked"); a known page write or a known blocked host
     "blocked, as expected", muted; the muted text in a box a darker grey (`--tone-muted`,
     #4b5563 in the light theme, at least 6.9:1 on the boxes' tints, where the page's #6b7280
     is under WCAG AA's 4.5:1 at 11-12px);
   - **less text**: the explanations behind "What's this?" (a `<details>`); "Who owns it?" a
     small action, lighter than the domain;
   - **live**: rows appear as requests happen, the card kept as the background writes the
     record (at most twice a second, ADR-1002).
   The browsing view (ADR-1021) takes the same boxes, tones, badges and "What's this?".

6. **`sign_in_url`** in the bundled manifests whose first start page isn't the sign-in page
   (Wealthsimple, BMO, Tangerine, Canada Life, Costco, Loblaw, ubank, CommBank, ING, Vanguard,
   Morgan Stanley; each a patch version up), the pages the panel's directory already opens. The
   others' first host's root is their sign-in, or no sign-in page on one of their hosts is
   known (Fidelity's is on a host its manifest doesn't declare; BIL's and Eurorisparmio's
   aren't known without their live sites). **"Sign in"** on the export page opens the
   manifest's `sign_in_url`, else the source's page, in a tab of the person's own.

## Alternatives considered

- **Recording the adapter's requests as the runtime tells of them**, checked again in the
  background (this ADR's first draft, ADR-1031's reasoning): only the runtime knows which
  segment is a token the adapter read, but a local adapter shares the runtime's realm and
  could tell of requests it never made, or not tell of one. The background records what it
  brokered, and takes only the withheld segments from the runtime.
- **Retrying without the report on any 400**: a 400 for the records themselves would then be
  sent twice; only Il Conto's naming `network_report` is the report's.
- **One report per export, sent once at its end**: a report is a run's, and Il Conto keeps it
  with that run's source run; each source's data goes as soon as its run ends (ADR-1005).
- **Tabs for the three groups** (the note's other option): boxes side by side show all three
  at once on the export page and stack in the popup, without a control to learn.
- **A shared renderer with Il Conto's web app now**: the shared view models are E-4's
  (`@ilconto/source-pages`, the plan's B1); this stream follows the same design by hand.

## Consequences

- The extension's runs keep their network report in Il Conto, beside the remote browser's,
  for as long as the instance keeps reports (90 days by default).
- An Il Conto without S-5's import API refuses a batch with `network_report` (its batches deny
  unknown fields): unpublished, no compatibility kept (the plan's §0.4).
- The pin is to an Il Conto commit on no main; the close-out moves it.
- Known limits: the page's requests stay by domain; `holds` checks the headers captured so
  far, as Il Conto's remote browser does; a token the adapter read is withheld only as the
  runtime says (a realm that says nothing leaves its own tokens in the path).
- Il Conto's own runner (`crates/adapter-run/src/domains.rs`, `Activity::requested`, at the
  pin) cuts a path before withholding, as this one did: a follow-up for Il Conto.
- Tests: the unit suite (the recorder's checks, the report's model, the card, the export's
  fields), and browser tests in Chromium and Firefox (`tests/browser/report.e2e.mjs`: an
  undeclared host blocked, the adapter's requests by path with no query value and the token's
  segment withheld, live then kept; `export.e2e.mjs`: the reports reach the stand-in Il Conto
  and Il Conto's release binary, kept with each source run).
