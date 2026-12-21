# ADR-1052: Export everything again, what Il Conto did with the rows, opening balances

- Status: Accepted
- Date: 2026-11-27; amended 2026-12-21 (Export everything again reads everything, the first day aside, below)
- Amends ADR-1005 (Export all, Export to Il Conto, Save files) and ADR-1003 (the adapters
  ported: BIL's, BMO's, TD EasyWeb's and CTFS's statement reading); the extension's side of
  Il Conto's ADR-1050 (opening balances for sources that start mid-history) and ADR-1051 (a review
  batch's counts, and a reviewed adapter's resent rows committed)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for
  both repositories)

## Context

The first real export, to an Il Conto the person had just set up, hit three gaps (the
user's question of 2026-11-27, "would another person be able to do a full export without
problems?"):

1. A source whose history starts at a statement's opening balance (BIL's statements reach
   back to 2015, each opening on the balance the one before closed on) came into an account
   the mapping inbox created with an opening balance of 0: every balance after it was off by
   that amount.
2. Once a source had been exported, nothing in the extension sent its whole history again:
   its next export always started a week before its last one. Removing and adding the source
   again was the only way, and it forgot the day the person chose for its first export.
3. Exporting a source again, mostly rows Il Conto already had, said "792 to review" though
   Il Conto's preview had 791 duplicates and 1 new row: a review batch waiting for review
   answered every row it held as `review`, and the export page added those up.

## Decision

Designer's calls, decided by the orchestrator on 2026-11-27.

1. **Export everything again.** Each source on the export page, and on its adapter's
   Details page (when the adapter is one of the person's sources), has "Export everything
   again from <source>". It first shows what it does, in a confirmation on the page ("The
   next export of <source> reads and sends its whole history again, from <the day you chose
   for its first export | as far back as the site goes>. Il Conto drops the rows it already
   has; saved files hold all of it."), with "Export everything again" and "Cancel"; Cancel
   changes nothing. Confirmed, the background's `export-source-again` (the exporter's
   `again(key)`) forgets that one source's last exports, to Il Conto and to files (`last:
   {ilconto: null, files: null}`), so its next run's `since` is its `from`, else none (the
   adapter's own default, its whole reach). One source at a time; refused (`busy`) while an
   export goes on. Nothing is sent until the person exports it: duplicates are Il Conto's to
   drop, as every overlapping export's are.
2. **What Il Conto did with the rows.** A review batch's answer carries `counts` (Il Conto's
   ADR-1051): `new` (committed to the books now), `duplicates` (already there), `refused`
   (invalid or forbidden), `unmapped` (held until their account is mapped), `waiting` (in
   the run waiting for review) and `waiting_because` (codes). The export page's line per
   source adds them up over its batches: "Sent to Il Conto: 1 new, 791 already imported, 0
   waiting for review", then "N waiting for their account to be mapped" and "N refused
   (codes)" only when there are any, and why rows wait in plain words (`unreviewed_adapter`:
   its adapter is local or nobody reviewed it; `not_trusted`: you haven't let this source's
   clean runs in without review; `flagged`: some rows look unusual; `balance_differs`: a
   balance doesn't agree with your books; `unchecked`: an account had no balance to check;
   `dropped`: pending rows the bank no longer lists would be deleted; `needs_answer`: some
   rows may be transactions you already have; `refused`: some rows were refused; a code it
   doesn't know, as it is). An Il Conto that answers no `counts` is read from its `summary`
   the same way (inserted, attached and replaced are new; held is unmapped; review is
   waiting).
3. **Opening balances.** An adapter that reads where an account's history starts sends that
   balance with `opening: true` (Il Conto's ADR-1050: the balance at the end of its `date`,
   the day before the first statement's period), at most one per account, on a full run only
   (no `since`: after a last import the history doesn't start there):
   - **BIL**: each account's first statement of account read (they come oldest first; one
     left out because it didn't read or add up passes it to the next one read), its
     "Ancien solde au" balance. Card statements have no opening balance.
   - **BMO** (eStatements): the earliest saved statement's opening balance, when it reaches
     before the API's first row (else the API's history starts earlier).
   - **TD EasyWeb** (eStatements): the same as BMO's, for a bank account's and a card's.
   - **CTFS**: the opening balance of the statement of the earliest billing date, when that
     statement is read with its balances (a billing date without a readable statement means
     the history starts before any balance read).
   - **Selfwealth** (added 2026-11-28): on a full run that read its whole cash account, the
     balance before the account's first row (its running balance less its amount), dated
     the day before.
   - **Bitstamp** (added 2026-11-28): on a full run that read everything (its export from
     Bitstamp's start, and every window of card purchases), a balance of 0 in the account's
     currency the day before its first row: the export reaches back to the account's
     opening, so it held nothing before.
   Not changed: CommBank's statement reading sends no balance from its statements, and the
   adapters reading only an API (Tangerine, Wealthsimple, ING, ubank, Vanguard,
   AustralianSuper, Fidelity, Morgan Stanley, TD WebBroker, the stores) know no balance at
   the start of their history; Canada Life's plan value at a period's start is an
   investment value it checks its flows against, not a cash balance; Eurorisparmio's
   statements are contributions, not account balances.

## Consequences

- The person's first full export of BIL, BMO, TD EasyWeb, CTFS, Selfwealth or Bitstamp lets Il Conto's mapping
  inbox create the account with the right opening balance; an existing account is only
  offered it.
- "Export everything again" is the one way to resend a source's history, without losing the
  source's first day; its rows come back as duplicates, which the export page now says.
- The export page's line no longer counts duplicates as rows to review; it shows `waiting`
  only for rows that do wait, with why.
- The pinned runtime's balance validator takes `opening` once the extension is pinned to an
  Il Conto with ADR-1050 (it is a boolean there); before that the extra property already
  passes.

## Amended 2026-12-21: everything, the first day aside

An operator's Vanguard run: its source's first day had been filled in by "Add sources" from Il
Conto's last day (ADR-1350), a day after rows Il Conto had lost, and "Export everything again"
still started there, so it couldn't bring them back; only removing the source and adding it
with no first day did. Now "Export everything again" (`everything`) makes the source's next
export read everything the site gives, its first day aside, whatever the destinations, until
an export of it reached Il Conto; then the usual rule again (ADR-1005 decisions 1 and 13), the
first day the person chose its lower bound as before.
