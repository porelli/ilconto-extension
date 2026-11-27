// Il Conto extension: the text of PDF statements, read with pdf.js (lib/),
// for the existing content scripts (the background's `parse-pdf`) and for
// adapters (`ctx.pdf.read`, the run's `pdf` operation, runner/runs.js).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Code reads the PDFs, never a model: pdf.js gives each page's text items
// (a string, its position and width), and this groups them into lines, or
// into rows of positioned cells for column-based parsers.
//
// - `parseLegacy` answers what `parse-pdf` always answered the content
//   scripts (CTFS, TD, BMO, CommBank): `{text}` (the lines in the PDF's own
//   order), with `cells` (rows from the page's bottom up, `y` from the
//   bottom) for `layout: 'cells'`.
// - `read` answers `ctx.pdf.read`'s two layouts, the same in every engine:
//   `{pages: [{page, lines: [string]}]}` for 'lines' and
//   `{pages: [{page, rows: [{y, cells: [{x, end, text}]}]}]}` for 'cells'.
//   Coordinates are PDF points from the page's top left, `y` rounded to a
//   point and `x` and `end` to a tenth, as `parse-pdf` rounds them; rows
//   are sorted top to bottom and their items left to right, and runs of
//   spaces collapse to one. Within its limits only (200 pages, 32 MiB,
//   20 s); a PDF it can't read, or one that has no text (a scanned
//   statement: there is no OCR), is a `PdfRefused` with its code.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoPdf = api;
})(globalThis, () => {
  'use strict';

  /** The most pages a PDF read for an adapter may have. */
  const MAX_PAGES = 200;
  /** The largest PDF read for an adapter, in bytes. */
  const MAX_BYTES = 32 * 1024 * 1024;
  /** How long one read for an adapter may take. */
  const TIME_MS = 20_000;
  /** Items whose baselines are closer than this, in points, are on one line. */
  const SAME_LINE = 3;
  /** A gap wider than this, in points, between two items starts a new cell. */
  const GAP = 1.5;
  const LAYOUTS = ['lines', 'cells'];

  /** A PDF the reader can't read: its code and what it says (the adapter's account fails, never the run). */
  class PdfRefused extends Error {
    constructor(code, message) {
      super(message);
      this.name = 'PdfRefused';
      this.code = code;
    }
  }

  /** The loading task of `bytes` (a copy: a real worker takes the buffer it is given). */
  const load = (lib, bytes) => lib.getDocument({ data: bytes.slice(), disableAutoFetch: true, disableStream: true });

  /** Each page's text items, in the PDF's order, with the page's box. */
  async function pagesOf(pdf, count = pdf.numPages) {
    const pages = [];
    for (let p = 1; p <= count; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      pages.push({ page: p, view: page.view, items: content.items });
    }
    return pages;
  }

  /** The text lines of `items` in the PDF's own order, as `parse-pdf` always built them. */
  function legacyLines(items, lines) {
    let currentY = null;
    let currentLine = '';
    for (const item of items) {
      if (!item.str && item.str !== '') continue;
      const y = Math.round(item.transform[5]);
      if (currentY === null) {
        currentY = y;
        currentLine = item.str;
      } else if (Math.abs(y - currentY) < SAME_LINE) {
        if (currentLine && !currentLine.endsWith(' ') && item.str && !item.str.startsWith(' ')) currentLine += ' ';
        currentLine += item.str;
      } else {
        lines.push(currentLine);
        currentY = y;
        currentLine = item.str;
      }
    }
    if (currentLine) lines.push(currentLine);
  }

  /**
   * The items of a page grouped into rows by baseline (`yOf` an item's
   * rounded y), in `order` (1 ascending, -1 descending), each row's items
   * left to right: [{y, items: [{x, w, s}]}]. `left` is the page's left edge.
   */
  function rowsOf(items, yOf, order, left) {
    const rows = new Map();
    for (const item of items) {
      if (typeof item.str !== 'string' || item.str === '') continue;
      const y = yOf(item);
      let key = null;
      for (const k of rows.keys()) {
        if (Math.abs(k - y) < SAME_LINE) {
          key = k;
          break;
        }
      }
      if (key === null) {
        key = y;
        rows.set(key, []);
      }
      rows.get(key).push({ x: item.transform[4] - left, w: item.width || 0, s: item.str });
    }
    return [...rows.keys()].sort((a, b) => order * (a - b)).map((y) => ({ y, items: rows.get(y).sort((a, b) => a.x - b.x) }));
  }

  const tenth = (n) => Math.round(n * 10) / 10;

  /**
   * A row's positioned cells. Some statements letter-space their text with
   * near-zero-width space glyphs: those are dropped, and a cell ends only at
   * a real gap (a wide space, or room between two items).
   */
  function cellsOf(items) {
    const cells = [];
    let cur = null;
    for (const it of items) {
      if (it.s.trim() === '') {
        if (it.w >= GAP && cur) {
          cells.push(cur);
          cur = null;
        }
        continue;
      }
      if (cur && it.x - cur.end > GAP) {
        cells.push(cur);
        cur = null;
      }
      if (!cur) cur = { x: it.x, end: it.x + it.w, text: '' };
      cur.text += it.s.replace(/\s+/g, ' ');
      cur.end = Math.max(cur.end, it.x + it.w);
    }
    if (cur) cells.push(cur);
    return cells.map((c) => ({ x: tenth(c.x), end: tenth(c.end), text: c.text.trim() }));
  }

  /** A row's text as one line: items joined as `parse-pdf` joins them, runs of spaces collapsed. */
  function lineOf(items) {
    let line = '';
    for (const { s } of items) {
      if (line && !line.endsWith(' ') && !s.startsWith(' ')) line += ' ';
      line += s;
    }
    return line.replace(/\s+/g, ' ').trim();
  }

  /**
   * What `parse-pdf` answers the content scripts for `bytes`: `{text}`, and
   * `cells` for `layout` 'cells' ([{page, y, cells}], y from the bottom).
   */
  async function parseLegacy(lib, bytes, layout) {
    const task = load(lib, bytes);
    try {
      const pages = await pagesOf(await task.promise);
      const lines = [];
      for (const { items } of pages) legacyLines(items, lines);
      if (layout !== 'cells') return { text: lines.join('\n') };
      const cells = [];
      for (const { page, items } of pages) {
        for (const row of rowsOf(items, (item) => Math.round(item.transform[5]), -1, 0)) {
          const found = cellsOf(row.items);
          if (found.length) cells.push({ page, y: row.y, cells: found });
        }
      }
      return { text: lines.join('\n'), cells };
    } finally {
      task.destroy();
    }
  }

  /** One page in `layout`, from the page's top. */
  function shaped({ page, view, items }, layout) {
    const [left, , , top] = view;
    const rows = rowsOf(items, (item) => Math.round(top - item.transform[5]), 1, left);
    if (layout === 'lines') return { page, lines: rows.map((r) => lineOf(r.items)).filter((l) => l !== '') };
    return {
      page,
      rows: rows.map((r) => ({ y: r.y, cells: cellsOf(r.items).filter((c) => c.text !== '') })).filter((r) => r.cells.length > 0),
    };
  }

  /** What pdf.js said, as a refusal of the reader's. */
  function refusedOf(error) {
    if (error instanceof PdfRefused) return error;
    if (error && error.name === 'PasswordException') return new PdfRefused('pdf_unreadable', 'the PDF is protected by a password');
    return new PdfRefused('pdf_unreadable', `the PDF doesn't read: ${(error && error.message) || String(error)}`);
  }

  /**
   * `bytes` (a Uint8Array) read in `layout` ('lines' or 'cells') with `lib`
   * (pdf.js): `{pages}`. `options`: `setTimeout` and `clearTimeout` for the
   * time limit, and the limits themselves (`maxPages`, `maxBytes`, `timeMs`).
   */
  async function read(lib, bytes, layout, options) {
    const { maxPages = MAX_PAGES, maxBytes = MAX_BYTES, timeMs = TIME_MS, setTimeout: later, clearTimeout: cancel } = options;
    if (!LAYOUTS.includes(layout)) throw new PdfRefused('pdf_layout_unknown', `a PDF reads as 'lines' or 'cells', not ${String(layout)}`);
    if (!lib) throw new PdfRefused('pdf_unavailable', "the extension's PDF reader didn't load");
    if (bytes.length > maxBytes) throw new PdfRefused('pdf_too_large', `the PDF is larger than ${maxBytes / (1024 * 1024)} MiB`);
    const task = load(lib, bytes);
    let timer;
    const timeout = new Promise((resolve, reject) => {
      timer = later(() => reject(new PdfRefused('pdf_timeout', `the PDF took longer than ${timeMs / 1000} s to read`)), timeMs);
    });
    const work = (async () => {
      const pdf = await task.promise;
      if (pdf.numPages > maxPages) throw new PdfRefused('pdf_too_many_pages', `the PDF has ${pdf.numPages} pages, more than ${maxPages}`);
      const pages = await pagesOf(pdf);
      if (pages.every((p) => !p.items.some((item) => typeof item.str === 'string' && item.str.trim() !== ''))) {
        throw new PdfRefused('pdf_no_text', 'the PDF has no text, only images (a scanned statement?): the extension reads no images');
      }
      return { pages: pages.map((p) => shaped(p, layout)) };
    })();
    // What the work says after the time limit is nobody's.
    work.catch(() => {});
    try {
      return await Promise.race([work, timeout]);
    } catch (error) {
      throw refusedOf(error);
    } finally {
      cancel(timer);
      task.destroy();
    }
  }

  return { MAX_PAGES, MAX_BYTES, TIME_MS, SAME_LINE, GAP, LAYOUTS, PdfRefused, parseLegacy, read, legacyLines, rowsOf, cellsOf, lineOf };
});
