// SPDX-License-Identifier: AGPL-3.0-or-later
// Synthetic CTFS statements as ctx.pdf.read(file, {layout: 'lines'}) answers
// them, written on the layout content/ctfs.js parsed: made up, from no real
// statement (tests/adapter-ctfs-statements.test.mjs). October's is also the
// PDF CTFS's synthetic site serves (adapters/ctfs/pages, written by
// tests/statement-pdfs.test.mjs).

/** A statement as ctx.pdf.read answers it: `pages` of lines. */
export const statement = (...pages) => ({ pages: pages.map((lines, i) => ({ page: i + 1, lines })) });

// September's: balances, interest, a payment, purchases over two pages, a
// description going on over lines, a repeat, a foreign amount.
export const OCTOBER = statement(
  [
    'Triangle Mastercard  Statement',
    'For the period: Sep 15, 2026 to Oct 14, 2026',
    'Previous balance $1,240.18',
    'Interest charges $3.10',
    'Fees $0.00',
    'New balance',
    'New balance $1,063.19',
    'Payments received',
    'Sep 20 Sep 21 PAYMENT THANK YOU -$500.00',
    'Total payments received -$500.00',
    'Purchases - Card #XXXX XXXX XXXX 4417',
    'Sep 28 Sep 29 MAPLEWOOD HARDWARE GUELPH ON -$19.99',
  ],
  [
    'Page 2 of 2',
    'Oct 2 Oct 3 OTTER CREEK',
    'BAKERY   GUELPH ON $12.75',
    'Oct 9 Oct 10 RIVERSIDE BOOKS',
    '',
    'TORONTO ON 290.70',
    'Oct 11 Oct 11 COFFEE CART $4.50',
    'Oct 11 Oct 11 COFFEE CART $4.50',
    'Oct 12 Oct 13 SUMMIT OUTFITTERS DENVER CO $27.45',
    'USD 20.00 @ 1.372500',
    'FOREIGN AMOUNT USD 20.00',
    '',
    'Total purchases for Card #XXXX XXXX XXXX 4417 $319.91',
    'Details of your interest charges',
    'Purchases 19.99% $3.10',
  ],
);

// August's: no balances, its purchases' total only (printed without a sign).
export const SEPTEMBER = statement([
  'For the period: August 15, 2026 to September 14, 2026',
  'Purchases - Card #XXXX XXXX XXXX 4417',
  'Aug 30 Aug 30 ANNUAL FEE REBATE -$5.00',
  'Sep 3 Sep 4 OTTER CREEK BAKERY $8.40',
  'Total purchases $3.40',
  'Details of your Canadian Tire store purchases',
  'Sep 3 Sep 4 NOT A TRANSACTION $1.00',
]);

