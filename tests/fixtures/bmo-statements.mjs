// SPDX-License-Identifier: AGPL-3.0-or-later
// Synthetic BMO eStatements as ctx.pdf.read(file, {layout: 'lines'}) answers
// them, modelled on the layout content/bmo.js parsed: no real statement.
// Keyed by each statement's date (tests/adapter-bmo*.test.mjs); 2026-01-15's
// and 2026-02-15's are also the PDFs BMO's synthetic site serves
// (adapters/bmo/pages, written by tests/statement-pdfs.test.mjs).

export const STATEMENTS = {
  '2025-12-15': { pages: [
      { page: 1, lines: [
        "BMO Bank of Montreal",
        "Everyday Banking statement",
        "For the period ending December 15, 2025",
        "Marlo Fenwick",
        "Primary Chequing Account # 0451 7720-118",
        "Date Description Amounts deducted from your account ($) Amounts added to your account ($) Balance ($)",
        "Nov 16 Opening balance 2,000.00",
        "Nov 20 Payroll Deposit JUNIPER LANE HOLDINGS 316.45 2,316.45",
        "Dec 15 Closing totals 0.00 316.45 2,316.45",
        "Page 1 of 1",
      ] },
    ] },
  // Two accounts; the chequing totals print no closing balance.
  '2026-01-15': { pages: [
      { page: 1, lines: [
        "BMO Bank of Montreal",
        "Everyday Banking statement",
        "For the period ending January 15, 2026",
        "Marlo Fenwick",
        "Primary Chequing Account # 0451 7720-118",
        "Date Description Amounts deducted from your account ($) Amounts added to your account ($) Balance ($)",
        "Dec 16 Opening balance 2,316.45",
        "Dec 18 INTERAC e-Transfer Received 650.00 2,966.45",
        "Dec 24 POS Purchase OSPREY BAKERY 48.20 2,918.25",
        "Dec 29 Pre-Authorized Payment HARBOURLIGHT",
        "HYDRO BPY/FAC",
        "92.35 2,825.90",
        "Jan 2 Monthly Plan Fee 4.00 2,821.90",
        "Jan 15 Closing totals 144.55 650.00",
        "Page 1 of 2",
      ] },
      { page: 2, lines: [
        "Savings Builder Account # 0451 9903-604",
        "Date Description Amounts deducted from your account ($) Amounts added to your account ($) Balance ($)",
        "Dec 16 Opening balance 1,000.00",
        "Dec 31 Interest 0.84 1,000.84",
        "Jan 5 Transfer to Chequing 200.00 800.84",
        "Jan 8 POS Purchase OSPREY BAKERY 12.10 788.74",
        "Jan 15 Closing totals 212.10 0.84 788.74",
        "Page 2 of 2",
      ] },
    ] },
  // The savings section goes on over a page ('(cont)'), with a wrapped line and two equal purchases.
  '2026-02-15': { pages: [
      { page: 1, lines: [
        "BMO Bank of Montreal",
        "Everyday Banking statement",
        "For the period ending February 15, 2026",
        "Marlo Fenwick",
        "Primary Chequing Account # 0451 7720-118",
        "Date Description Amounts deducted from your account ($) Amounts added to your account ($) Balance ($)",
        "Jan 16 Opening balance 2,821.90",
        "Jan 20 POS Purchase OSPREY BAKERY 25.00 2,796.90",
        "Feb 1 INTERAC e-Transfer Received 100.00 2,896.90",
        "Feb 15 Closing totals 25.00 100.00 2,896.90",
        "Page 1 of 3",
      ] },
      { page: 2, lines: [
        "Savings Builder Account # 0451 9903-604",
        "Date Description Amounts deducted from your account ($) Amounts added to your account ($) Balance ($)",
        "Jan 16 Opening balance 788.74",
        "Jan 22 POS Purchase OSPREY BAKERY 12.10 776.64",
        "Jan 22 POS Purchase OSPREY BAKERY 12.10 764.54",
        "Page 2 of 3",
      ] },
      { page: 3, lines: [
        "Savings Builder Account # 0451 9903-604 (cont)",
        "Date Description Amounts deducted from your account ($) Amounts added to your account ($) Balance ($)",
        "Feb 2 Deposit from Chequing 300.00 1,064.54",
        "Feb 10 Pre-Authorized Payment HARBOURLIGHT",
        "HYDRO BPY/FAC 64.00 1,000.54",
        "Feb 15 Closing totals 88.20 300.00 1,000.54",
        "Page 3 of 3",
      ] },
    ] },
};
