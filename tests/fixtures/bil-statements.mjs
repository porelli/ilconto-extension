// SPDX-License-Identifier: AGPL-3.0-or-later
// Synthetic BIL statements as ctx.pdf.read(file, {layout: 'lines'}) answers
// them, written on the layout adapters/bil/adapter.js reads: made up, from no
// real statement (tests/adapter-bil-statements.test.mjs). They are also the
// PDFs BIL's synthetic site serves (adapters/bil/pages, written by
// tests/statement-pdfs.test.mjs), so its harness run reads them end to end.

/** A statement as ctx.pdf.read answers it: `pages` of lines. */
export const statement = (...pages) => ({ pages: pages.map((lines, i) => ({ page: i + 1, lines })) });

/**
 * A page with text beside its table: `column` its lines (one every 14
 * points, as `statement`'s), `beside` texts in the margin to their right,
 * each `at` a line's place (a fraction falls between two lines, a whole
 * number on that line's baseline), and `lines` what ctx.pdf.read gives
 * back, the page's lines sorted by height (tests/helpers/pdf.mjs's
 * statementPdf writes the column and the margin; tests/statement-pdfs.test.mjs
 * holds the reader to `lines`).
 */
export const boxed = (column, beside, lines) => ({ column, beside, lines });

// The site's current account (EUR): three statements of account, chained
// (each opening the one before's closing), the API's history starting on
// 2026-10-02 inside the third; and the card statement of its Mastercard,
// whose total the second debits.
export const SITE = {
  // August: two pages, the table's header again on the second, a row's
  // reference left out.
  'statement-2026-08.pdf': statement(
    [
      'BANQUE INTERNATIONALE A LUXEMBOURG (SYNTHETIC)',
      'Votre contrat : 00000000',
      'Extrait de compte au 31.08.2026',
      'INFORMATIONS DE COMPTE',
      'Date Communication Valeur Montant',
      'Ancien solde au 31.07.2026 600,00 +',
      '01.08 BIL CITY PACKAGE COMMISSION MENSUELLE 01.08.26 6,50 -',
      '14.08 VIREMENT EN VOTRE FAVEUR 14.08.26 1.800,00 +',
      'SYNTHETIC EMPLOYER SARL',
      'Salary August',
    ],
    [
      'INFORMATIONS DE COMPTE',
      'Page : 2 / 2',
      'Date Communication Valeur Montant',
      '20.08 PAIEMENT CARTE DE DEBIT 19.08.26 93,50 -',
      'SYNTHETIC SHOP, LUXEMBOURG (LUX), 19.08.2026 12:00',
      'Référence C.00000001.SYN',
      'Nouveau solde au 31.08.2026 2.300,00 +',
      'Communication',
      'Some news from the bank.',
    ],
  ),
  // September: the card statement's total debited on its day, and the
  // account box printed in the margin beside the rows, as BILnet prints it:
  // the reader, sorting the page's lines by height, puts the box's lines
  // among the rows, its heading and a line of it on rows' baselines after
  // their amounts.
  'statement-2026-09.pdf': {
    pages: [{ page: 1, ...boxed(
      [
        'Extrait de compte au 30.09.2026',
        'Date Communication Valeur Montant',
        'Ancien solde au 31.08.2026 2.300,00 +',
        '01.09 BIL CITY PACKAGE COMMISSION MENSUELLE 01.09.26 6,50 -',
        '05.09 DOMICILIATION 05.09.26 57,25 -',
        'notre référence SYN0000000002',
        'communication MASTERCARD GOLD 0000XXXX4321',
        'RELEVE MASTERCARD AU 20/08/2026',
        '10.09 ORDRE PERMANENT 10.09.26 250,00 -',
        'SYNTHETIC LANDLORD',
        'Rent September',
        '28.09 VIREMENT 28.09.26 1.956,25 -',
        'SYNTHETIC SAVINGS ACCOUNT',
        'Nouveau solde au 30.09.2026 30,00 +',
      ],
      [
        { at: 3, text: 'INFORMATIONS DE COMPTE' },
        { at: 3.5, text: 'Votre contrat : 00000000' },
        { at: 4, text: 'Votre compte : LU00 0000 0000 0000 0000' },
        { at: 4.5, text: 'Titulaire : M SYNTHETIC HOLDER' },
        { at: 5.5, text: 'Type : Compte courant' },
        { at: 6.5, text: 'Votre contact : SYNTHETIC ADVISER' },
        { at: 7.5, text: 'Date : 30.09.2026' },
      ],
      // What the reader gives back.
      [
        'Extrait de compte au 30.09.2026',
        'Date Communication Valeur Montant',
        'Ancien solde au 31.08.2026 2.300,00 +',
        '01.09 BIL CITY PACKAGE COMMISSION MENSUELLE 01.09.26 6,50 - INFORMATIONS DE COMPTE',
        'Votre contrat : 00000000',
        '05.09 DOMICILIATION 05.09.26 57,25 - Votre compte : LU00 0000 0000 0000 0000',
        'Titulaire : M SYNTHETIC HOLDER',
        'notre référence SYN0000000002',
        'Type : Compte courant',
        'communication MASTERCARD GOLD 0000XXXX4321',
        'Votre contact : SYNTHETIC ADVISER',
        'RELEVE MASTERCARD AU 20/08/2026',
        'Date : 30.09.2026',
        '10.09 ORDRE PERMANENT 10.09.26 250,00 -',
        'SYNTHETIC LANDLORD',
        'Rent September',
        '28.09 VIREMENT 28.09.26 1.956,25 -',
        'SYNTHETIC SAVINGS ACCOUNT',
        'Nouveau solde au 30.09.2026 30,00 +',
      ],
    ) }],
  },
  // October: straddles the API, whose rows start on 2026-10-02: only its
  // first row is read, and its closing balance is the API's to give.
  'statement-2026-10.pdf': statement([
    'Votre contrat : 00000000',
    'Extrait de compte au 31.10.2026',
    'INFORMATIONS DE COMPTE',
    'Date Communication Valeur Montant',
    'Ancien solde au 30.09.2026 30,00 +',
    '01.10 PAIEMENT CARTE DE DEBIT 30.09.26 4,53 -',
    'SYNTHETIC BAKERY, LUXEMBOURG (LUX), 30.09.2026 08:15',
    '02.10 FRAIS 02.10.26 3,00 -',
    '15.10 VIREMENT EN VOTRE FAVEUR 15.10.26 1.800,00 +',
    'SYNTHETIC EMPLOYER SARL',
    'Salary October',
    'Nouveau solde au 31.10.2026 1.822,47 +',
  ]),
  // The Mastercard's August statement: a purchase in dollars over three lines.
  'card-2026-08.pdf': statement([
    'RELEVÉ CARTE',
    'MASTERCARD GOLD ...4321',
    'Relevé de carte(s) au 20/08/2026',
    '02/08/2026 03/08/2026 SYNTHETIC CAFE LUXEMBOURG - 4,50',
    '06/08/2026 07/08/2026 SYNTHETIC STORE NEW YORK 60,00 USD',
    '(1,089918)',
    '- 55,05',
    '10/08/2026 11/08/2026 SYNTHETIC REFUND + 2,30',
    'Total des mouvements - 57,25',
    'Le montant de 57,25 EUR sera débité en date du 05/09/2026 du compte IBAN LU00 0000 0000 0000 0000.',
  ]),
};
