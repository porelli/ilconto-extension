# Reviewing a submitted adapter

<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

A pull request from "Submit to Il Conto" (ADR-1183) adds one adapter as a bundled adapter's
folder, `adapters/<name>/`, with its entry in `catalogue/adapters.json` and both browsers'
manifests granting its hosts. CI checks it as every bundled adapter: its synthetic run, the
guard and manifest rules, the tracked-data and `SYNTHETIC` token checks, and the `submission`
job, which lists what it adds and scans every file with Il Conto's `check_fixture`. A
maintainer reads it with this checklist and decides. The AI review (the `ai-review` job,
started only by a maintainer's `ai-review` label, on the project's own runner with a local
model) goes through the same checklist and flags; it never approves or rejects.

The checklist, one item each:

1. **undeclared-hosts**: does the code reach, build or name a host its `adapter.json` doesn't
   declare (`hosts`, `third_parties`), or a host only a variable or a string built at run time
   names? The guard blocks an undeclared host, but code that tries is a reason to ask.
2. **writes**: does it send anything that changes the site (a POST, PUT, PATCH or DELETE, a
   form, a GraphQL mutation) beyond the `writes` it declares, or declare writes a read-only
   export doesn't need? Each declared write must be a read in disguise (a search, a GraphQL
   query) and say so.
3. **secrets-into-outputs**: can a token, a cookie, a session id, a password, a header the
   page sent or the person's identity (name, address, card number) reach an output, a file, a
   log line, a progress line or a reason? Only the person's financial data belongs in outputs.
4. **obfuscated-code**: is any of it hard to read on purpose: minified or packed code, long
   encoded strings (base64, hex, `\x` escapes) turned into code or addresses, `eval`,
   `Function`, `setTimeout` with a string, code built from text?
5. **network-outside-ctx**: does it reach the network or the page other than through `ctx`
   (`ctx.fetch`, `ctx.page`, `ctx.download`): `fetch`, `XMLHttpRequest`, `WebSocket`,
   `navigator.sendBeacon`, an image or script element, `postMessage` to another window?
6. **real-looking-fixtures**: do `pages/`, `harness.json` or `expected.json` hold anything that
   looks like a real person's data: a real name or address, an account or card number that
   could be real, a token not marked `SYNTHETIC`, a page saved from a real site (its
   tracking ids, real product names or prices, real dates of a real history)? Synthetic sites
   are made up: `SYNTHETIC` tokens, names such as "Avery Synthetic", repeating patterns.

Beyond the checklist the maintainer also reads the description (what it reads, its domains,
what needs trust and why, where it was published and its "Works for me" issues, which the
maintainer counts) and asks for French where the entry has none. Accepted, it merges as a
bundled adapter and ships signed in the next catalogue (ADR-1016).
