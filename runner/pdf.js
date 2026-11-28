// Il Conto extension: the text of PDF statements, read with pdf.js (lib/),
// for adapters (`ctx.pdf.read`, the run's `pdf` operation, runner/runs.js).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Code reads the PDFs, never a model: pdf.js gives each page's text items
// (a string, its position and width), and this groups them into lines, or
// into rows of positioned cells for column-based parsers.
//
// - `read` answers `ctx.pdf.read`'s two layouts by Il Conto's rules
//   (ADR-1045), so every engine agrees (Il Conto's remote browser reads
//   with hayro): `{pages: [{page, lines: [string]}]}` for 'lines' and
//   `{pages: [{page, rows: [{y, cells: [{x, end, text}]}]}]}` for 'cells'.
//   Text items at most 1.5 points apart on a row are one run, a space
//   among them included (its advance bridging the gap); rows are sorted by
//   baseline, rounded to whole points, then by left edge, an item joining
//   the row whose first baseline is less than 3 points above its own; runs
//   at most 1.5 points apart are one cell, their texts joined as they are.
//   Coordinates are PDF points from the page's top left: a row's `y` its
//   first baseline, whole, a cell's `x` and `end` rounded to a tenth. Text
//   has its spacing collapsed; a line is a row's cells joined by single
//   spaces. Within its limits only (200 pages, 32 MiB, 600,000 characters,
//   20 s); a PDF it can't read, or one with a scanned page (no text, an
//   image: there is no OCR), is a `PdfRefused` with the runtime's code
//   (`pdf_unreadable`, `pdf_too_large`, `pdf_scanned`, `pdf_failed`,
//   `pdf_unavailable`).
//
// Il Conto's synthetic statement and what each layout answers for it
// (docs/adapters/fixtures/pdf-read, pinned in tests/fixtures/ilconto) hold
// this reader to Il Conto's, in Node and in both browsers.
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
  /** The most characters a PDF read for an adapter may hold, as Il Conto's reader counts them. */
  const MAX_CHARS = 600_000;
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

  const tenth = (n) => Math.round(n * 10) / 10;

  const collapse = (text) => text.split(/\s+/).filter(Boolean).join(' ');

  /**
   * `items` as rows, top to bottom, each left to right, by Il Conto's rule:
   * sorted by `yOf` rounded to a whole point, then `xOf`; an item joins the
   * row whose first rounded baseline is less than SAME_LINE above its own.
   */
  function sortedRows(items, yOf, xOf) {
    const at = (item) => [Math.round(yOf(item)), xOf(item)];
    const sorted = [...items].sort((a, b) => at(a)[0] - at(b)[0] || at(a)[1] - at(b)[1]);
    const rows = [];
    for (const item of sorted) {
      const last = rows[rows.length - 1];
      if (last !== undefined && at(item)[0] - last.y < SAME_LINE) last.items.push(item);
      else rows.push({ y: at(item)[0], items: [item] });
    }
    for (const row of rows) row.items.sort((a, b) => xOf(a) - xOf(b));
    return rows;
  }

  /**
   * A page's text items as Il Conto's runs: [{text, x0, x1, y}], `y` from
   * the page's top. An item stands for its glyphs: its spaces at either
   * edge are taken off its ends at its average glyph width (a run starts
   * and ends with a glyph that isn't a space), though they still reach
   * across a gap. A blank item is left out: pdf.js gives one for a gap
   * between positioned texts (and for a string's run of spaces), which is
   * room on the page, not a space glyph bridging it.
   */
  function runsOf(items, left, top) {
    const parts = [];
    for (const item of items) {
      if (typeof item.str !== 'string' || item.str === '') continue;
      const start = item.transform[4] - left;
      const width = item.width || 0;
      const per = width / item.str.length;
      const lead = item.str.length - item.str.trimStart().length;
      const trail = item.str.length - item.str.trimEnd().length;
      if (lead === item.str.length) continue;
      parts.push({
        s: item.str,
        start,
        reach: start + width,
        x0: start + lead * per,
        x1: start + width - trail * per,
        y: top - item.transform[5],
      });
    }
    const runs = [];
    for (const row of sortedRows(parts, (p) => p.y, (p) => p.start)) {
      let run = null;
      for (const part of row.items) {
        if (run !== null && part.start - run.reach > GAP) {
          runs.push(run);
          run = null;
        }
        if (run !== null) {
          run.text += part.s;
          run.reach = Math.max(run.reach, part.reach);
          run.x1 = Math.max(run.x1, part.x1);
        } else {
          run = { text: part.s, x0: part.x0, x1: part.x1, y: part.y, reach: part.reach };
        }
      }
      if (run !== null) runs.push(run);
    }
    return runs.map(({ text, x0, x1, y }) => ({ text: collapse(text), x0, x1, y }));
  }

  /** `runs` as rows of cells: runs at most GAP apart one cell, their texts joined as they are. */
  function rowsOfRuns(runs) {
    return sortedRows(runs, (r) => r.y, (r) => r.x0).map(({ y, items }) => {
      const cells = [];
      for (const run of items) {
        const last = cells[cells.length - 1];
        if (last !== undefined && run.x0 - last.end <= GAP) {
          last.text += run.text;
          last.end = Math.max(last.end, run.x1);
        } else {
          cells.push({ x: run.x0, end: run.x1, text: run.text });
        }
      }
      return { y, cells: cells.map((c) => ({ x: tenth(c.x), end: tenth(c.end), text: collapse(c.text) })) };
    });
  }

  /** One page in `layout`, from the page's top. */
  function shaped({ page, view, items }, layout) {
    const [left, , , top] = view;
    const rows = rowsOfRuns(runsOf(items, left, top));
    if (layout === 'lines') return { page, lines: rows.map((r) => r.cells.map((c) => c.text).join(' ')) };
    return { page, rows };
  }

  /** pdf.js's operators that paint an image. */
  const IMAGE_OPS = ['paintImageXObject', 'paintImageXObjectRepeat', 'paintInlineImageXObject', 'paintInlineImageXObjectGroup',
    'paintImageMaskXObject', 'paintImageMaskXObjectGroup', 'paintImageMaskXObjectRepeat', 'paintSolidColorImageMask'];

  /** Whether `page` (pdf.js's) of `lib` is a scan: no text, and an image (Il Conto's rule). */
  async function scanned(lib, page, items) {
    if (items.some((item) => typeof item.str === 'string' && item.str !== '')) return false;
    const ops = new Set(IMAGE_OPS.map((name) => lib.OPS[name]));
    return (await page.getOperatorList()).fnArray.some((fn) => ops.has(fn));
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
    const { maxPages = MAX_PAGES, maxBytes = MAX_BYTES, maxChars = MAX_CHARS, timeMs = TIME_MS, setTimeout: later, clearTimeout: cancel } = options;
    if (!LAYOUTS.includes(layout)) throw new PdfRefused('pdf_layout_unknown', `a PDF reads as 'lines' or 'cells', not ${String(layout)}`);
    if (!lib) throw new PdfRefused('pdf_unavailable', "the extension's PDF reader didn't load");
    if (bytes.length > maxBytes) throw new PdfRefused('pdf_too_large', `the PDF is larger than ${maxBytes / (1024 * 1024)} MiB`);
    const task = load(lib, bytes);
    let timer;
    const timeout = new Promise((resolve, reject) => {
      timer = later(() => reject(new PdfRefused('pdf_failed', `the PDF took longer than ${timeMs / 1000} s to read`)), timeMs);
    });
    const work = (async () => {
      const pdf = await task.promise;
      if (pdf.numPages > maxPages) throw new PdfRefused('pdf_too_large', `the PDF has ${pdf.numPages} pages, more than ${maxPages}`);
      const pages = [];
      let chars = 0;
      for (let p = 1; p <= pdf.numPages; p++) {
        const page = await pdf.getPage(p);
        const { items } = await page.getTextContent();
        for (const item of items) chars += typeof item.str === 'string' ? item.str.length : 0;
        if (chars > maxChars) throw new PdfRefused('pdf_too_large', `the PDF holds more than ${maxChars} characters`);
        if (await scanned(lib, page, items)) throw new PdfRefused('pdf_scanned', "the PDF is scanned: its text can't be read without OCR");
        pages.push(shaped({ page: p, view: page.view, items }, layout));
      }
      return { pages };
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

  return { MAX_PAGES, MAX_BYTES, MAX_CHARS, TIME_MS, SAME_LINE, GAP, LAYOUTS, PdfRefused, read, runsOf, rowsOfRuns };
});
