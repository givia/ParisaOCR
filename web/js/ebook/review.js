// A person's corrections of a book, as the page makes them (the editing half of
// parisaocr/ebook/corrections.py): the same review.json data, so a book corrected here converts the
// same in Python.
//
// A page the person changed is kept whole, as page labels: the converter's decision for every OCR
// line when the person first changed the page, with the person's changes on top (their fields
// listed per line in "h"). Book-level corrections sit beside the pages; every change is logged (the
// page as it was before), so it can be undone.

export const VERSION = 1;
export const LINE_FIELDS = ['r', 'l', 'n', 'p', 'm', 'a', 'x', 't']; // role, level, note number, paragraph start,
//   markers, marker words, corrected text, heading text as printed
// captions (the port's own): for each of `figures`, the OCR rows of its caption's lines (null: not decided)
// untables (the port's own): boxes of tables the converter found that are not tables
// blocks (the port's own): boxes drawn round the parts of the page in the order they are read (columns)
// added (the port's own): records, as the OCR gives them, of lines it missed and the person had read; they are
//   rows of the page after its own
export const PAGE_FIELDS = ['type', 'pn', 'crop', 'rotate', 'tables', 'figures', 'captions', 'untables', 'keep', 'blocks', 'added'];
export const MISSING_FIELDS = ['r', 'l', 'n', 'p', 'm', 'a', 't', 'before', 'after'];
const HISTORY = 300;

const clone = (/** @type {any} */ v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export function empty() {
  return { version: VERSION, pages: {}, book: {}, ignored: [], history: [] };
}

/** Whether a person changed anything on PAGE. @param {any} page */
export function human(page) {
  return Boolean(page.h?.length) || (page.lines ?? []).some((/** @type {any} */ it) => it.h?.length);
}

/** @param {number[]} a @param {number[]} b */
function iou(a, b) {
  const x0 = Math.max(a[0], b[0]), y0 = Math.max(a[1], b[1]), x1 = Math.min(a[2], b[2]), y1 = Math.min(a[3], b[3]);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
  return union > 0 ? inter / union : 0;
}

/** {row now: item} for a page's stored line items, found again among ROWS. @param {any[]} items @param {Record<number, any>} rows */
function match(items, rows) {
  /** @type {Record<number, any>} */
  const out = {};
  for (const it of items) {
    const row = it.i, b = it.b;
    if (row in rows && !(row in out) && (b == null || iou(b, rows[row].bbox) >= 0.6)) { out[row] = it; continue; }
    if (!b) continue;
    let best = null, bv = -1;
    for (const r of Object.keys(rows)) { const v = iou(b, rows[Number(r)].bbox); if (v > bv) { bv = v; best = Number(r); } }
    if (best !== null && !(best in out) && bv >= 0.5) out[best] = it;
  }
  return out;
}

/**
 * A page's labels from the converter's decisions (corrections.snapshot): DECIDED as the build's view
 * gives a page ({lines: {row: decision}, type, n, missing, toc}), ROWS the page's OCR rows ({row: {bbox, text}}).
 * @param {any} decided @param {Record<number, any>} rows
 */
export function snapshot(decided, rows) {
  const lines = [];
  for (const r of Object.keys(rows).map(Number).sort((a, b) => a - b)) {
    const d = { ...(decided.lines?.[r] ?? { r: 'noise' }) };
    /** @type {Record<string, any>} */
    const item = { i: r, r: d.r ?? 'noise' };
    for (const k of ['l', 'n', 'p', 'm', 'a', 't']) {
      const v = d[k];
      const set = !(v == null || v === 0 || v === false || v === '' || (Array.isArray(v) && !v.length));
      if (set || (k === 'p' && 'p' in d)) item[k] = v;
    }
    item.b = rows[r].bbox.map((/** @type {number} */ v) => Math.trunc(v));
    item.o = rows[r].text;
    item.h = [];
    lines.push(item);
  }
  /** @type {Record<string, any>} */
  const page = { type: decided.type ?? 'text' };
  if (decided.n != null && decided.n >= 1) page.pn = String(decided.n);
  return { page, lines, missing: [...(decided.missing ?? [])], toc: [...(decided.toc ?? [])], h: [] };
}

/** The page as the converter reads it now, with what the person changed on it on top. @param {any} stored @param {any} decided @param {Record<number, any>} rows */
function current(stored, decided, rows) {
  const page = snapshot(decided, rows);
  if (!stored) return page;
  const mine = match((stored.lines ?? []).filter((/** @type {any} */ it) => it.h?.length), rows);
  for (const it of page.lines) {
    const old = mine[it.i];
    if (!old) continue;
    for (const k of old.h) {
      if (k in old) it[k] = clone(old[k]);
      else delete it[k];
    }
    it.h = [...old.h];
    if (old.was) it.was = { ...old.was };
  }
  const ph = [...(stored.h ?? [])];
  for (const k of ph) {
    if (PAGE_FIELDS.includes(k) && k in (stored.page ?? {})) page.page[k] = clone(stored.page[k]);
    else if (k === 'missing' || k === 'toc') page[k] = clone(stored[k] ?? []);
  }
  page.h = ph;
  return page;
}

/** @param {any} data @param {any} entry */
function log(data, entry) {
  entry.when = new Date().toISOString().slice(0, 19);
  data.history.push(entry);
  data.history.splice(0, Math.max(0, data.history.length - HISTORY));
}

/**
 * Apply EDITS to page PDF (corrections.edit_page): {lines: {row: {field: value | null}}, page: {field:
 * value | null}, missing?: [...], toc?: [...]}; null takes the person's change back. -> the page's labels.
 * @param {any} data @param {number} pdf @param {any} decided @param {Record<number, any>} rows @param {any} edits
 */
export function editPage(data, pdf, decided, rows, edits) {
  const before = clone(data.pages[pdf]) ?? null;
  const page = current(data.pages[pdf], decided, rows);
  const byRow = Object.fromEntries(page.lines.map((/** @type {any} */ it) => [it.i, it]));
  const base = Object.fromEntries(snapshot(decided, rows).lines.map((it) => [it.i, it]));
  for (const [rowKey, fields] of Object.entries(edits.lines ?? {})) {
    const row = Number(rowKey), it = byRow[row];
    if (!it) continue;
    for (const [k, v] of Object.entries(/** @type {Record<string, any>} */ (fields))) {
      if (!LINE_FIELDS.includes(k)) continue;
      const h = new Set(it.h ?? []);
      const was = { ...(it.was ?? {}) };
      if (v == null || (k === 'x' && v === it.o)) { // back to the converter's reading
        if (k in (base[row] ?? {})) it[k] = clone(base[row][k]); else delete it[k];
        h.delete(k);
        delete was[k];
      } else {
        if (!h.has(k)) was[k] = it[k] ?? null;
        it[k] = clone(v);
        h.add(k);
      }
      it.h = [...h].sort();
      if (Object.keys(was).length) it.was = was; else delete it.was;
    }
  }
  const ph = new Set(page.h ?? []);
  for (const [k, v] of Object.entries(edits.page ?? {})) {
    if (!PAGE_FIELDS.includes(k)) continue;
    if (v == null) { delete page.page[k]; ph.delete(k); } else { page.page[k] = clone(v); ph.add(k); }
  }
  if (edits.missing != null) {
    page.missing = edits.missing.filter((/** @type {any} */ m) => m && String(m.t ?? '').trim())
      .map((/** @type {any} */ m) => Object.fromEntries(MISSING_FIELDS.filter((k) => k in m).map((k) => [k, m[k]])));
    ph.add('missing');
  }
  if (edits.toc != null) { page.toc = edits.toc; ph.add('toc'); }
  page.h = [...ph].sort();
  page.reviewed = true;
  data.pages[pdf] = page;
  log(data, { pdf, before });
  return page;
}

/** The page back to the converter's own decisions. @param {any} data @param {number} pdf */
export function revertPage(data, pdf) {
  if (pdf in data.pages) {
    log(data, { pdf, before: clone(data.pages[pdf]) });
    delete data.pages[pdf];
  }
}

/** Book-level corrections: {meta: {field: value | null}, cover: pdf page | null}. @param {any} data @param {any} edits */
export function editBook(data, edits) {
  const before = clone(data.book);
  const meta = (data.book.meta ??= {});
  for (const [k, v] of Object.entries(edits.meta ?? {})) {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) delete meta[k]; else meta[k] = v;
  }
  if ('cover' in edits) {
    if (edits.cover == null) delete data.book.cover; else data.book.cover = Number(edits.cover);
  }
  log(data, { book: before });
}

/** Take the last change back. -> what it was about, or null. @param {any} data */
export function undo(data) {
  const entry = data.history.pop();
  if (!entry) return null;
  if ('pdf' in entry) {
    if (entry.before == null) delete data.pages[entry.pdf]; else data.pages[entry.pdf] = entry.before;
  } else if ('book' in entry) data.book = entry.book;
  return entry;
}

/** The page's labels as they stand (the converter's, with the person's on top). @param {any} data @param {number} pdf @param {any} decided @param {Record<number, any>} rows */
export function pageLabels(data, pdf, decided, rows) {
  return current(data.pages[pdf], decided, rows);
}
