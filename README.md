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
scripts/build.sh          # dist/firefox and dist/chrome
```

- Firefox: `about:debugging` › This Firefox › Load Temporary Add-on › `dist/firefox/manifest.json`.
- Chrome: `chrome://extensions` › Developer mode › Load unpacked › `dist/chrome`.

## Tests

```sh
npm test                  # node --test, Node 22 or later; no dependencies
```

Tests use synthetic fixtures only. Never commit real statements, exports, page captures or
tokens: `.playwright-mcp/`, `.superpowers/` and `dist/` stay ignored, and a test fails if a
data file is tracked. CI (`.github/workflows/ci.yml`) runs the tests and builds both manifests.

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
