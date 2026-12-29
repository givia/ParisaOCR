// A book's OCR pages to an EPUB, the whole converter (parisaocr/ebook/convert.py's `convert`, from the loaded pages on):
// a person's corrections -> page layout (line-role models, a page labeller's labels, the corrected pages) -> the pages
// a person set (type, crop, rotation, pictures, tables, number) -> pages marked as figures -> a second look at the ink
// (fractions, note markers) -> page order -> book structure (marks, the cover a person chose) -> the book's data ->
// EPUB, in convert.py's order. Not here: running the OCR, re-reading note numbers (notenum), turning figure pages
// (layout.orient_figures: the page does it), the QA report text (report.py) and epubcheck.

import { analyzeAll } from './layout.js';
import { refine } from './refine.js';
import { order } from './order.js';
import { build } from './structure.js';
import { write } from './epub.js';
import { bookMeta } from './labels.js';
import { applyPages, labelsFor, load as loadCorrections, pageRows } from './corrections.js';
import { applyFigures, load as loadMarks } from './marks.js';
import { get, or, truthy } from './pydata.js';

/**
 * Convert PAGES (`source.load`'s Page objects, as loaded) to an EPUB.
 *
 * - inkOf(page) -> Promise<Ink>: each page's ink (`ink.js`).
 * - roles: the line-role models (`roles.loadModels`), or null for the rules alone; mode: PARISAOCR_ROLES_MODE.
 * - readMarks: reads raised marks as digits (`markers.ReadMarks`), or null.
 * - labels: a page labeller's labels, or null: {pages: {pdf index: p-NNN.json's data}, outline: book_outline.json's
 *   data or null, meta: book_meta.json's data or null} (`labels.js`).
 * - corrections: the review panel's corrections (NAME.review.json's data, parsed), or null.
 * - rowsOf(pdf) -> Map {row: {bbox, text}}: the OCR rows of a page as read (`source.rows` of its JSONL records), for
 *   finding a corrected line again; by default they come from the loaded pages (`corrections.pageRows`).
 * - marks: a marks file's data (NAME.marks.json, parsed), or null.
 * - meta: the book's data the user gave ({title, subtitle, author, publisher, language, isbn, ...}); what the labeller
 *   read fills what is missing, the person's corrections come last; name: the title when there is none (the PDF's name).
 * - image, fonts, tables, anchors: as `epub.write` takes them.
 * - cache: an `inkcache.InkCache` that keeps what is read of the pages' ink for the next build of the same book.
 *
 * -> {book, epub (the EPUB's bytes), meta (as written), report (the Book's report, a Map), info (stamps, roles),
 *    markers (note markers found in the ink), reviewed (pages followed as a person corrected them), layouts, ordered}.
 * @param {any[]} pages
 * @param {{ inkOf: (page: any) => Promise<any>, roles?: any, mode?: string, readMarks?: any, labels?: any,
 *   corrections?: any, rowsOf?: (pdf: number) => Map<number, any>, marks?: any, meta?: Record<string, any>,
 *   name?: string, image: any, fonts: any, tables?: string, anchors?: boolean, cache?: any }} opts
 */
export async function convert(pages, { inkOf, roles = null, mode = 'hybrid', readMarks = null, labels = null, corrections = null,
  rowsOf, marks = null, meta = {}, name = 'book', image, fonts, tables = 'image', anchors = false, cache = null }) {
  // a person's corrections from the review panel: the pages they changed decide as given
  const corr = loadCorrections(corrections);
  const byIndex = new Map(pages.map((p) => [p.index, p]));
  const rows = rowsOf ?? ((/** @type {number} */ pdf) => (byIndex.has(pdf) ? pageRows(byIndex.get(pdf)) : new Map()));
  const reviewed = corr.pages.size ? labelsFor(corr, rows) : new Map();
  const marked = loadMarks(marks);
  const info = new Map();
  const layouts = await analyzeAll(pages, { inkOf, roles, mode, report: info, labels, reviewed, cache });
  applyPages(layouts, reviewed); // page types, crops, rotations, pictures, tables a person set
  if (marked) applyFigures(marked, layouts);
  let markers = 0;
  for (const L of layouts) markers += await refine(L, inkOf, { readMarks, cache });
  const ordered = order(layouts);
  const book = build(ordered, marked, get(or(corr.book, new Map()), 'cover'));

  const out = { ...meta };
  if (labels) { // what the labeller read on the cover, title and imprint pages fills what the user did not give
    const found = bookMeta(labels);
    const people = [['author', found.get('authors') ?? null], ['translator', found.get('translators') ?? null], ['editor', found.get('editors') ?? null]];
    for (let [k, v] of [...people, ...['title', 'subtitle', 'publisher', 'isbn', 'year'].map((x) => [x, found.get(x) ?? null])]) {
      v = Array.isArray(v) ? v.filter((x) => truthy(x)).join('، ') : v;
      if (truthy(v) && !truthy(out[k])) out[k] = v;
    }
  }
  for (const [k, v] of or(get(or(corr.book, new Map()), 'meta'), new Map())) { // the person's word comes last, and stands
    if (truthy(v)) out[k] = Array.isArray(v) ? v.join('، ') : v;
  }
  if (!truthy(out.title)) {
    let front = null;
    for (const ch of book.chapters) {
      if (ch.kind !== 'front') continue;
      const b = ch.blocks.find((/** @type {any} */ x) => x.kind === 'lines' && x.rows && x.rows.length);
      if (b) { front = b.rows[0]; break; }
    }
    out.title = or(front, name);
  }
  const epub = await write(book, out, { image, fonts, tables, anchors });
  return { book, epub, meta: out, report: book.report, info, markers, reviewed, layouts, ordered };
}
