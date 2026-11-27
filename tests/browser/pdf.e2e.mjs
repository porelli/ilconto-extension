// SPDX-License-Identifier: AGPL-3.0-or-later
// PDF statements read by code in both browsers (the user's decision of
// 2026-11-27: the PDF support the content scripts had, for adapters'
// ctx.pdf.read): runner/pdf.js with the extension's pdf.js, in Chrome's
// service worker (pdf.js's worker in its thread) and Firefox's background
// page (a worker of its own), answers the same lines and cells as in Node
// and as Il Conto's reader (its synthetic statement and the two answers it
// pins, docs/adapters/fixtures/pdf-read, ADR-1045), and the reader's
// refusals. The PDFs are synthetic, Il Conto's or written by the test.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { makePdf } from '../helpers/pdf.mjs';
import { ROOT } from './extension.mjs';
import { BROWSERS, suite } from './harness.mjs';

const ILCONTO = path.join(ROOT, 'tests/fixtures/ilconto/docs/adapters/fixtures/pdf-read');

const STATEMENT = [
  [
    { x: 300, y: 120, text: '-12.50' },
    { x: 50, y: 120, text: '2026-10-02' },
    { x: 120, y: 121, text: 'SYNTHETIC   COFFEE' },
    { x: 50, y: 80, text: 'Example Bank statement' },
  ],
  [{ x: 50, y: 60, text: 'Page two' }],
];
const base64 = (bytes) => Buffer.from(bytes).toString('base64');

for (const name of BROWSERS) {
  describe(`PDF statements read in ${name}`, { concurrency: false }, () => {
    let world;
    const read = async (bytes, layout) => {
      const answer = await world.browser.send({ ilcontoTest: 'pdf-read', base64: base64(bytes), layout });
      assert.equal(answer.ok, true, answer.error);
      return answer.value;
    };
    before(async () => {
      world = await suite(name);
      await world.browser.send({ ilcontoTest: 'ready' });
    });
    after(() => world.close());

    test('lines: per page, top to bottom, left to right, spaces collapsed', async () => {
      assert.deepEqual(await read(makePdf(STATEMENT, { box: [10, 20, 622, 812] }), 'lines'), {
        read: {
          pages: [
            { page: 1, lines: ['Example Bank statement', '2026-10-02 SYNTHETIC COFFEE -12.50'] },
            { page: 2, lines: ['Page two'] },
          ],
        },
      });
    });

    test("cells: y from the page's top, x and end to a tenth, as in Node", async () => {
      assert.deepEqual(await read(makePdf(STATEMENT), 'cells'), {
        read: {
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
        },
      });
    });

    test("Il Conto's synthetic statement: the lines and cells Il Conto's reader answers", async () => {
      const bytes = fs.readFileSync(path.join(ILCONTO, 'statement.pdf'));
      for (const layout of ['lines', 'cells']) {
        const expected = JSON.parse(fs.readFileSync(path.join(ILCONTO, `statement.${layout}.json`), 'utf8'));
        assert.deepEqual(await read(bytes, layout), { read: expected }, layout);
      }
    });

    test("what it can't read: a scanned statement, a broken file", async () => {
      assert.deepEqual(await read(makePdf([[{ image: [40, 40, 500, 700] }]]), 'lines'), {
        refused: { name: 'PdfRefused', code: 'pdf_scanned', message: "the PDF is scanned: its text can't be read without OCR" },
      });
      const broken = await read(new TextEncoder().encode('not a PDF'), 'cells');
      assert.equal(broken.refused.code, 'pdf_unreadable');
    });
  });
}
