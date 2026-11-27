// SPDX-License-Identifier: AGPL-3.0-or-later
// The PDF statements the ports' synthetic sites serve (TD, CTFS, CommBank,
// BMO, ADR-1003) and BIL's: real PDFs, so the runs on their pages read them with the
// extension's own reader end to end, in Node (the harnesses' host.pdf) and in
// both browsers (tests/browser/bundled-x3a.e2e.mjs, bundled-x3b.e2e.mjs).
// Each is written by statementPdf (tests/helpers/pdf.mjs) from the tests'
// own synthetic answers (tests/fixtures/*-statements.mjs, made up, no real
// statement), so the reader gives back what the parsers' tests read, and
// is held here to its source: ILCONTO_BLESS=1 writes them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { SITE as BIL } from './fixtures/bil-statements.mjs';
import { STATEMENTS as BMO } from './fixtures/bmo-statements.mjs';
import { SITE as COMMBANK } from './fixtures/commbank-statements.mjs';
import { OCTOBER } from './fixtures/ctfs-statements.mjs';
import { SAVINGS, VISA } from './fixtures/td-easyweb-statements.mjs';
import { pdfjs, statementPdf } from './helpers/pdf.mjs';
import { load, ROOT } from './helpers/runner.mjs';

const pdf = load('runner/pdf.js');
const base64 = (bytes) => Buffer.from(bytes).toString('base64');
const json = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
/** A server action's answer of a PDF, as NetBank sends it: its base64 in a text row the result names. */
const rsc = (bytes) => {
  const b64 = base64(bytes);
  return Buffer.from(`2:T${b64.length.toString(16)},${b64}0:{"a":"$@1"}\n1:{"success":true,"data":{"content":"$2","fileName":"Statement.pdf"}}\n`);
};

/** Each page that is a statement: where, its source answer, and how its site sends it. */
export const SITES = [
  { file: 'adapters/td-easyweb/pages/document-b2-0930.json', answer: SAVINGS, layout: 'cells', send: (b) => json({ document: { content: base64(b) } }) },
  { file: 'adapters/td-easyweb/pages/document-c4-1008.json', answer: VISA, layout: 'lines', send: (b) => json({ document: { content: base64(b) } }) },
  { file: 'adapters/ctfs/pages/statement-a-1014.json', answer: OCTOBER, layout: 'lines', send: (b) => json({ data: base64(b) }) },
  { file: 'adapters/commbank/pages/statement-2021-06.rsc', answer: COMMBANK, layout: 'cells', send: rsc },
  { file: 'adapters/bmo/pages/statement-2026-01.pdf', answer: BMO['2026-01-15'], layout: 'lines', send: (b) => Buffer.from(b) },
  { file: 'adapters/bmo/pages/statement-2026-02.pdf', answer: BMO['2026-02-15'], layout: 'lines', send: (b) => Buffer.from(b) },
  ...Object.entries(BIL).map(([name, answer]) => ({ file: `adapters/bil/pages/${name}`, answer, layout: 'lines', send: (b) => Buffer.from(b) })),
];

for (const { file, answer, layout, send } of SITES) {
  test(`${file} is the PDF of its synthetic answer, and reads back as text`, async () => {
    const bytes = statementPdf(answer);
    const page = send(bytes);
    if (process.env.ILCONTO_BLESS === '1') fs.writeFileSync(path.join(ROOT, file), page);
    assert.deepEqual(fs.readFileSync(path.join(ROOT, file)), page);
    const read = await pdf.read(pdfjs(), bytes, layout, { setTimeout, clearTimeout });
    assert.equal(read.pages.length, answer.pages.length);
    // Its lines as the answer's, spacing aside (a reader may part or join cells where the answer did otherwise).
    const words = (a) => a.pages.flatMap((p) => (p.lines || p.rows.flatMap((r) => r.cells.map((c) => c.text)))).join(' ').split(/\s+/).filter(Boolean);
    assert.deepEqual(words(JSON.parse(JSON.stringify(read))), words(answer));
    // A page with a margin beside its table reads as its lines sorted by height, the margin's among the rows'.
    answer.pages.forEach((p, i) => {
      if (p.column !== undefined) assert.deepEqual(read.pages[i].lines, p.lines);
    });
  });
}
