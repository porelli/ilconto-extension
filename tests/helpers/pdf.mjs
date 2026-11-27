// Test helper: synthetic PDFs written here (never a real statement), and
// pdf.js (lib/) loaded in Node as the extension's background loads it, with
// its in-thread worker.
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { ROOT, load } from './runner.mjs';

/**
 * A text as a PDF string: `\\`, `(` and `)` escaped, and a character past
 * ASCII as its WinAnsi (Latin-1) code in octal, as the fonts' encoding reads
 * it (BIL's statements are in French).
 */
const escape = (text) => text.replace(/[\\()]/g, (c) => `\\${c}`).replace(/[\u0080-\uffff]/g, (c) => {
  const code = c.charCodeAt(0);
  if (code < 0xa0 || code > 0xff) throw new Error(`no WinAnsi code for ${c}`);
  return `\\${code.toString(8)}`;
});

/**
 * A PDF of `pages`, each a list of texts `{x, y, text, size, font}` (y from
 * the page's top, in points, in Helvetica or `font: 'Courier'`),
 * `{rect: [x, y, w, h]}` (a filled box: no text) or `{image: [x, y, w, h]}`
 * (a one-pixel grey picture drawn over the box, as a scan is), `scale` a
 * text's horizontal scaling in percent (`Tz`), on a `box`
 * media box ([x0, y0, x1, y1], US letter).
 */
export function makePdf(pages, { box = [0, 0, 612, 792] } = {}) {
  const objects = [];
  objects[1] = '<</Type/Catalog/Pages 2 0 R>>';
  objects[3] = '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>';
  objects[4] = '<</Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8/Length 1>>\nstream\n\x7f\nendstream';
  objects[5] = '<</Type/Font/Subtype/Type1/BaseFont/Courier/Encoding/WinAnsiEncoding>>';
  const kids = [];
  let n = 6;
  for (const items of pages) {
    const page = n++;
    const content = n++;
    kids.push(`${page} 0 R`);
    const body = items.map((item) => {
      if (item.rect) return `${item.rect[0] + box[0]} ${box[3] - item.rect[1] - item.rect[3]} ${item.rect[2]} ${item.rect[3]} re f`;
      if (item.image) return `q ${item.image[2]} 0 0 ${item.image[3]} ${item.image[0] + box[0]} ${box[3] - item.image[1] - item.image[3]} cm /Im1 Do Q`;
      const scale = item.scale === undefined ? '' : ` ${item.scale} Tz`;
      return `BT /${item.font === 'Courier' ? 'F2' : 'F1'} ${item.size || 10} Tf${scale} 1 0 0 1 ${item.x + box[0]} ${box[3] - item.y} Tm (${escape(item.text)}) Tj ET`;
    }).join('\n');
    objects[page] = `<</Type/Page/Parent 2 0 R/MediaBox[${box.join(' ')}]/Resources<</Font<</F1 3 0 R/F2 5 0 R>>/XObject<</Im1 4 0 R>>>>/Contents ${content} 0 R>>`;
    objects[content] = `<</Length ${body.length}>>\nstream\n${body}\nendstream`;
  }
  objects[2] = `<</Type/Pages/Kids[${kids.join(' ')}]/Count ${pages.length}>>`;
  let out = '%PDF-1.4\n';
  const offsets = [];
  for (let i = 1; i < objects.length; i++) {
    offsets[i] = out.length;
    out += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<</Size ${objects.length}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/** Where a page's text beside its table (a margin box) starts, in points from the left. */
const BESIDE = 400;
/** A Courier glyph's advance, in thousandths of the em, and the size statements are written in. */
const COURIER = 600;
const SIZE = 10;

/**
 * A synthetic PDF that `ctx.pdf.read` reads as `answer` (`{pages}` in the
 * 'lines' or the 'cells' layout, written by a test): each line one text,
 * 14 points below the last; each cell a Courier text at its `x` and `y`,
 * scaled across to end at its `end`. So a port's hand-written answers
 * become the statements its synthetic site serves, read by the real
 * reader end to end. A page with a `column` and texts `beside` it
 * (tests/fixtures/bil-statements.mjs's `boxed`) is written as the column's
 * lines and, right of them, the margin's texts at their places; its `lines`
 * are what the reader gives back.
 */
export function statementPdf(answer) {
  const pages = answer.pages.map((p) => (p.column !== undefined
    ? [...p.column.map((text, i) => ({ x: 40, y: 40 + 14 * i, text })), ...p.beside.map(({ at, text }) => ({ x: BESIDE, y: 40 + 14 * at, text }))]
    : p.lines !== undefined
    ? p.lines.map((text, i) => ({ x: 40, y: 40 + 14 * i, text }))
    : p.rows.flatMap((row) => row.cells.map((c) => {
      // Squeezed, never stretched: a stretched space is wider than pdf.js's
      // 0.6 em, which it reads as a gap; a larger size leaves room to squeeze.
      const natural = (COURIER / 1000) * c.text.length;
      const size = Math.max(SIZE, ((c.end - c.x) / natural) * 1.05);
      return { x: c.x, y: row.y, text: c.text, font: 'Courier', size, scale: ((c.end - c.x) * 100) / (natural * size) };
    }))));
  const deepest = Math.max(...pages.flat().map((t) => t.y));
  return makePdf(pages, { box: [0, 0, 612, Math.max(792, Math.ceil(deepest) + 40)] });
}

let lib = null;

/** pdf.js, loaded once in a context of its own with its worker in the same thread (as Chrome's service worker runs it). */
export function pdfjs() {
  if (lib !== null) return lib;
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout, clearTimeout, URL, TextDecoder, TextEncoder, structuredClone, queueMicrotask, ReadableStream, WritableStream,
  });
  context.globalThis = context;
  context.self = context;
  for (const file of ['lib/pdf.min.js', 'lib/pdf.worker.min.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context);
  lib = context.pdfjsLib;
  return lib;
}

/**
 * The extension's PDF reader as the runtime's Host gives it (`host.pdf`,
 * runner/pdf.js with pdf.js, as the background reads a run's file):
 * `bytesOf(id)` the bytes of a file the run saved.
 */
export function hostReader(bytesOf) {
  const pdf = load('runner/pdf.js');
  return { read: async (id, layout) => pdf.read(pdfjs(), bytesOf(id), layout, { setTimeout, clearTimeout }) };
}
