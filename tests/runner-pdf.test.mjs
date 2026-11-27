// The text of PDF statements (runner/pdf.js): the content scripts'
// `parse-pdf` and adapters' `ctx.pdf.read`, on synthetic PDFs written by the
// test (tests/helpers/pdf.mjs) and read by the extension's own pdf.js.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { inBrowser, load, plain } from './helpers/runner.mjs';
import { makePdf, pdfjs } from './helpers/pdf.mjs';

const pdf = load('runner/pdf.js');
const timers = { setTimeout, clearTimeout };

/** A synthetic statement: its content out of order (the amount first, the heading last), a line on two baselines a point apart. */
const STATEMENT = [
  [
    { x: 300, y: 120, text: '-12.50' },
    { x: 50, y: 120, text: '2026-10-02' },
    { x: 120, y: 121, text: 'SYNTHETIC   COFFEE' },
    { x: 50, y: 80, text: 'Example Bank statement' },
  ],
  [{ x: 50, y: 60, text: 'Page two' }],
];

/** The refusal `promise` ends with: its code and message. */
async function refused(promise) {
  try {
    await promise;
  } catch (error) {
    return { name: error.name, code: error.code, message: error.message };
  }
  throw new Error('it read');
}

test("ctx.pdf.read's lines: per page, top to bottom, left to right, spaces collapsed, from the page's top whatever its box", async () => {
  for (const box of [[0, 0, 612, 792], [10, 20, 622, 812]]) {
    const read = await pdf.read(pdfjs(), makePdf(STATEMENT, { box }), 'lines', timers);
    assert.deepEqual(plain(read), {
      pages: [
        { page: 1, lines: ['Example Bank statement', '2026-10-02 SYNTHETIC COFFEE -12.50'] },
        { page: 2, lines: ['Page two'] },
      ],
    });
  }
});

test("ctx.pdf.read's cells: rows with y from the page's top, cells split at real gaps, x and end to a tenth of a point", async () => {
  const read = await pdf.read(pdfjs(), makePdf(STATEMENT, { box: [10, 20, 622, 812] }), 'cells', timers);
  assert.deepEqual(plain(read), {
    pages: [
      {
        page: 1,
        rows: [
          { y: 80, cells: [{ x: 50, end: 161.2, text: 'Example Bank statement' }] },
          {
            y: 120,
            cells: [
              { x: 50, end: 101.1, text: '2026-10-02' },
              { x: 120, end: 176.7, text: 'SYNTHETIC' },
              { x: 185, end: 225.6, text: 'COFFEE' },
              { x: 300, end: 328.4, text: '-12.50' },
            ],
          },
        ],
      },
      { page: 2, rows: [{ y: 60, cells: [{ x: 50, end: 91.7, text: 'Page two' }] }] },
    ],
  });
});

test("parse-pdf answers the content scripts what it always did: the lines in the PDF's order, cells from the page's bottom", async () => {
  const bytes = makePdf(STATEMENT);
  const text = '-12.50 2026-10-02 SYNTHETIC COFFEE\nExample Bank statement\nPage two';
  assert.deepEqual(plain(await pdf.parseLegacy(pdfjs(), bytes)), { text });
  assert.deepEqual(plain(await pdf.parseLegacy(pdfjs(), bytes, 'cells')), {
    text,
    cells: [
      { page: 1, y: 712, cells: [{ x: 50, end: 161.2, text: 'Example Bank statement' }] },
      {
        page: 1,
        y: 672,
        cells: [
          { x: 50, end: 101.1, text: '2026-10-02' },
          { x: 120, end: 176.7, text: 'SYNTHETIC' },
          { x: 185, end: 225.6, text: 'COFFEE' },
          { x: 300, end: 328.4, text: '-12.50' },
        ],
      },
      { page: 2, y: 732, cells: [{ x: 50, end: 91.7, text: 'Page two' }] },
    ],
  });
  // A PDF that doesn't read fails as pdf.js says.
  await assert.rejects(pdf.parseLegacy(pdfjs(), new TextEncoder().encode('not a PDF')), /Invalid PDF/);
});

test("the bytes read are a copy: the caller's are left as they were", async () => {
  const bytes = makePdf(STATEMENT);
  const before = bytes.length;
  await pdf.read(pdfjs(), bytes, 'lines', timers);
  assert.equal(bytes.length, before);
});

test('a PDF that has no text (a scanned statement) says so: there is no OCR', async () => {
  const scanned = makePdf([[{ rect: [40, 40, 500, 700] }], [{ rect: [40, 40, 100, 100] }]]);
  assert.deepEqual(await refused(pdf.read(pdfjs(), scanned, 'lines', timers)), {
    name: 'PdfRefused',
    code: 'pdf_no_text',
    message: 'the PDF has no text, only images (a scanned statement?): the extension reads no images',
  });
  // One page with text is a PDF with text; its empty pages have no lines, no rows.
  const mixed = makePdf([[{ rect: [40, 40, 500, 700] }], [{ x: 50, y: 50, text: 'Total 1.00' }]]);
  assert.deepEqual(plain(await pdf.read(pdfjs(), mixed, 'lines', timers)), { pages: [{ page: 1, lines: [] }, { page: 2, lines: ['Total 1.00'] }] });
  assert.deepEqual(plain(await pdf.read(pdfjs(), mixed, 'cells', timers)), { pages: [{ page: 1, rows: [] }, { page: 2, rows: [{ y: 50, cells: [{ x: 50, end: 94.5, text: 'Total 1.00' }] }] }] });
});

test('the limits: 200 pages, 32 MiB, 20 s, a layout of the two; each a refusal of the reader', async () => {
  assert.deepEqual([pdf.MAX_PAGES, pdf.MAX_BYTES, pdf.TIME_MS], [200, 32 * 1024 * 1024, 20_000]);
  const bytes = makePdf(STATEMENT);
  assert.deepEqual(await refused(pdf.read(pdfjs(), bytes, 'lines', { ...timers, maxPages: 1 })), {
    name: 'PdfRefused', code: 'pdf_too_many_pages', message: 'the PDF has 2 pages, more than 1',
  });
  assert.deepEqual(await refused(pdf.read(pdfjs(), new Uint8Array(pdf.MAX_BYTES + 1), 'lines', timers)), {
    name: 'PdfRefused', code: 'pdf_too_large', message: 'the PDF is larger than 32 MiB',
  });
  assert.deepEqual(await refused(pdf.read(pdfjs(), bytes, 'words', timers)), {
    name: 'PdfRefused', code: 'pdf_layout_unknown', message: "a PDF reads as 'lines' or 'cells', not words",
  });
  assert.deepEqual(await refused(pdf.read(undefined, bytes, 'lines', timers)), {
    name: 'PdfRefused', code: 'pdf_unavailable', message: "the extension's PDF reader didn't load",
  });
  // The time limit ends the read, and the read is given up (its task destroyed).
  const cancelled = [];
  const late = { setTimeout: (fn, ms) => { fn(); return ms; }, clearTimeout: (t) => cancelled.push(t) };
  assert.deepEqual(await refused(pdf.read(pdfjs(), bytes, 'lines', late)), {
    name: 'PdfRefused', code: 'pdf_timeout', message: 'the PDF took longer than 20 s to read',
  });
  assert.deepEqual(cancelled, [20_000]);
});

test("what pdf.js can't read is the reader's refusal: a broken file, a password, anything it throws", async () => {
  assert.deepEqual(await refused(pdf.read(pdfjs(), new TextEncoder().encode('not a PDF'), 'cells', timers)), {
    name: 'PdfRefused', code: 'pdf_unreadable', message: "the PDF doesn't read: Invalid PDF structure.",
  });
  const destroyed = [];
  const failing = (reason) => ({
    getDocument: () => ({ promise: Promise.reject(reason), destroy: () => destroyed.push(reason) }),
  });
  const password = Object.assign(new Error('No password given'), { name: 'PasswordException' });
  assert.deepEqual(await refused(pdf.read(failing(password), new Uint8Array(4), 'lines', timers)), {
    name: 'PdfRefused', code: 'pdf_unreadable', message: 'the PDF is protected by a password',
  });
  assert.deepEqual(await refused(pdf.read(failing('worker gone'), new Uint8Array(4), 'lines', timers)), {
    name: 'PdfRefused', code: 'pdf_unreadable', message: "the PDF doesn't read: worker gone",
  });
  assert.equal(destroyed.length, 2);
});

test("the lines and cells' rules, item by item: letter-spacing glyphs, empty items, marked content, spaces at an item's edge", () => {
  const item = (str, x, y, width) => ({ str, transform: [1, 0, 0, 1, x, y], width });
  // parse-pdf's lines: marked content (no str) skipped, an empty item kept, a space not doubled.
  const lines = [];
  pdf.legacyLines([{ type: 'beginMarkedContent' }, item('A', 0, 700, 5), item('', 6, 700, 0), item(' B', 9, 700, 5), item('C', 0, 650, 5)], lines);
  assert.deepEqual(lines, ['A B', 'C']);
  // An item without a width is one point wide at its x.
  const rows = pdf.rowsOf([item('x', 4, 10), item('', 9, 10, 0), { type: 'endMarkedContent' }], (i) => i.transform[5], 1, 0);
  assert.deepEqual(plain(rows), [{ y: 10, items: [{ x: 4, w: 0, s: 'x' }] }]);
  // Letter-spaced text: near-zero-width space glyphs neither split a cell nor show; a wide one does.
  const cells = pdf.cellsOf([
    { x: 0, w: 4, s: 'T' }, { x: 4.2, w: 0.1, s: ' ' }, { x: 4.4, w: 4, s: 'D' },
    { x: 9, w: 3, s: ' ' }, { x: 12, w: 4, s: 'B  K' },
  ]);
  assert.deepEqual(plain(cells), [{ x: 0, end: 8.4, text: 'TD' }, { x: 12, end: 16, text: 'B K' }]);
  assert.deepEqual(plain(pdf.cellsOf([{ x: 0, w: 2, s: ' ' }])), []);
  assert.equal(pdf.lineOf([{ s: 'a ' }, { s: 'b' }, { s: ' c' }, { s: '   ' }]), 'a b c');
});

test('in the background it is the global IlContoPdf, beside pdf.js', async () => {
  const ctx = inBrowser(['runner/pdf.js']);
  const read = await ctx.IlContoPdf.read(pdfjs(), makePdf(STATEMENT), 'lines', timers);
  assert.deepEqual(plain(read.pages[1]), { page: 2, lines: ['Page two'] });
});
