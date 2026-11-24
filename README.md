# Il Conto

**Il Conto browser extension: export your banks, investments and receipts to Il Conto.**

The extension reads your accounts, transactions, holdings, equity grants and store receipts
from the sites you are signed in to, with your own session, and saves them as files Il Conto
imports: bank CSV, investment CSV, grants CSV and `ilconto.receipts` v1 JSON. It reads the
sites' own data and saves files on your machine; it never types, clicks or submits a form on a
site for you.

Supported today: Wealthsimple, TD EasyWeb, TD WebBroker, BMO, Tangerine, Canadian Tire Bank,
Canada Life (Canada); ubank, CommBank, ING, Vanguard, AustralianSuper (Australia); Morgan
Stanley at Work, Fidelity NetBenefits (United States); Costco and the Loblaw (PC Express)
banners (receipts).

## Build and load

```sh
npm ci                    # the dev dependencies the build and tests use
scripts/build.sh          # dist/firefox and dist/chrome
```

- Firefox: `about:debugging` › This Firefox › Load Temporary Add-on › `dist/firefox/manifest.json`.
- Chrome: `chrome://extensions` › Developer mode › Load unpacked › `dist/chrome`.

## Tests

```sh
npm test                  # node --test, Node 22 or later
npm run coverage          # the same, with the gate: 100% of the runner's, its scripts' and the bundled adapters' lines
npm run lint              # ESLint on the runner, the bundled adapters and their tooling
npm run test:browser      # Chromium (npx playwright-core install chromium) and Firefox
npm run check:pin         # Il Conto's pinned files are as vendor/ilconto/PIN.json pins them
```

Tests use synthetic fixtures only. Never commit real statements, exports, page captures or
tokens: `.playwright-mcp/`, `.superpowers/` and `dist/` stay ignored, and a test fails if a
data file is tracked (Il Conto's synthetic fixtures in `tests/fixtures/ilconto/` only as
`PIN.json` pins them, a bundled adapter's in `adapters/<id>/fixtures/` only as pages its
synthetic site serves, every token in them marked `SYNTHETIC`). CI (`.github/workflows/ci.yml`) runs all of these and builds both
manifests.

## Adapters

Il Conto's adapters run in the extension under the guard its design asks for
([docs/adr/1002-the-runner-in-the-extension.md](docs/adr/1002-the-runner-in-the-extension.md)):
bundled ones from `adapters/` (ported from the clients above so far: Tangerine, TD EasyWeb,
TD WebBroker and BMO; ubank, ING, CommBank, Vanguard, AustralianSuper and Canada Life;
Wealthsimple, [ADR-1003](docs/adr/1003-the-adapters-ported.md); Costco's and the Loblaw
banners' receipts, [ADR-1004](docs/adr/1004-costco-and-loblaw-receipts.md); each with its
synthetic pages and the run they give, `ILCONTO_BLESS=1 node --test tests/adapters-*.test.mjs
tests/adapter-*.test.mjs` to rewrite it), recipes from Il Conto's catalogue, and local adapters you add
on the adapters page (the ⚙ in the panel), once you approved the domains each may reach,
which run as user scripts once you allow them (Chrome asks once; the page shows how). A run
works in a tab of its own, closed when it ends, and its notice lists what the guard blocked.
The toolbar button opens the panel and pauses the extension on a site or everywhere, so you
can use a supported site without it. Il Conto's runtime is pinned in `vendor/ilconto/`:
`ILCONTO_REPO=<Il Conto checkout> node scripts/pin-ilconto.mjs --rev <commit>` moves the pin,
`--check` compares it with that commit.

A bundled adapter is a folder `adapters/<id>/` (ADR-1003): `adapter.json` (its manifest),
`adapter.js`, and `fixtures/` (synthetic pages in Il Conto's `site.json` format, the headers
the page sends, `expected.json`). `tests/adapters.test.mjs` runs it on its pages with Il
Conto's runtime and compares `expected.json`; `tests/browser/adapters.e2e.mjs` runs the same
in both browsers, the pages served at the adapter's own hosts by the tests' proxy. Ported so
far: Wealthsimple. Morgan Stanley at Work and Fidelity NetBenefits wait for a change to Il
Conto's adapter manifest and a new pin (ADR-1003, "Not done here"). The existing content scripts keep the panel's CSV export until the
runner's "Save files" writes an adapter's outputs (plan stream X-5).

## Design

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): what each file does.
- The extension's decisions are Il Conto's ADRs (one sequence for both repositories, the
  extension's from ADR-1001), with the design in Il Conto's
  `docs/superpowers/specs/2026-11-23-bank-adapters-design.md`.

## Licence

The Il Conto extension is free software, licensed under the
[GNU Affero General Public License v3.0 or later](LICENSE) (`AGPL-3.0-or-later`), as Il Conto
is. Contributions are signed off (`git commit -s`).

`lib/pdf.min.js` and `lib/pdf.worker.min.js` are [pdf.js](https://github.com/mozilla/pdf.js)
3.11.174, Copyright Mozilla Foundation, Apache-2.0 ([lib/LICENSE-pdf.js.txt](lib/LICENSE-pdf.js.txt)).
