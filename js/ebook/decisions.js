// What the converter made of every OCR line of a book, for the review panel (parisaocr/ebook/decisions.py).
//
// Each line gets a decision in the page labeller's vocabulary (`labels`): its role, a heading's level, whether it
// starts a paragraph, the number of the note it starts (0 where it continues one). `structure` records most of them on
// the lines as it builds the book (`decide`, as `l.decided`, a Map); the layout's running header and page number, the
// contents pages and the lines nothing took (stamps, specks, lines below the reading) are filled in here. A page's
// decisions in this form are what the panel shows and what a person's corrections start from (`corrections`).

export const ROLES = ['body', 'heading', 'byline', 'epigraph', 'quote', 'verse', 'note', 'endnote', 'reference', 'caption',
  'table', 'figure', 'contents', 'header', 'pagenum', 'noise', 'other'];

/** The OCR rows a line stands for: its own, those of the pieces it was joined from, and number boxes joined to it. @param {any} l @returns {number[]} */
function rows(l) {
  const out = (l.marker_rows ?? []).filter((/** @type {number} */ r) => r >= 0); // a raised number boxed apart, joined to it
  for (const x of l.parts && l.parts.length ? l.parts : [l]) {
    if (x.row >= 0) out.push(x.row);
    out.push(...(x.joined ?? []).filter((/** @type {number} */ r) => r >= 0));
    if (x !== l) out.push(...(x.marker_rows ?? []).filter((/** @type {number} */ r) => r >= 0));
  }
  return out;
}

/**
 * {pdf page: {"n": printed page or None, "kind": text|figure|blank, "type": the page's kind in the labeller's words,
 * "lines": {row: decision}, "missing", "toc"}} for every page of the book. Dicts are Maps, as in the graph format.
 * @param {any[]} layouts @param {any} book @param {any} ordered @returns {Map<number, Map<string, any>>}
 */
export function collect(layouts, book, ordered) {
  // a page kept without a number (`order`: its key is a float in Python) has no printed number
  const apart = new Set(ordered.apart.map((/** @type {any[]} */ a) => a[0]));
  /** @type {Map<number, number>} */
  const nOf = new Map(ordered.pages.map((/** @type {[any, number]} */ [L, n]) => [L.page.index, n]));
  const tocPages = new Set(book.report.get('toc_pages') ?? []);
  const opens = new Map(book.chapters.map((/** @type {any} */ ch) => [ch.page, ch.kind]));
  /** @type {Map<number, Map<string, any>>} */
  const out = new Map();
  for (const L of layouts) {
    const p = L.page;
    const n = nOf.has(p.index) ? nOf.get(p.index) : null;
    /** @type {Map<number, Map<string, any>>} */
    const lines = new Map();
    const put = (/** @type {any} */ l, /** @type {Map<string, any>} */ d) => {
      for (const r of rows(l)) if (!lines.has(r)) lines.set(r, new Map(d));
    };
    /** @type {Map<string, any>[]} */
    const missing = [];
    for (const l of p.lines) { // what structure recorded, with what a labeller said beyond it (kept when a person reviews)
      if (!l.decided) continue;
      const d = new Map(l.decided);
      for (const [k, attr] of [['m', 'label_m'], ['a', 'label_a'], ['t', 'label_t']]) {
        const v = l[attr];
        if (v && (typeof v !== 'object' || v.length || v.size)) d.set(k, v);
      }
      if (l.row === -1) { // a line the OCR missed: a heading as the labeller gave it, a line a person added
        const m = new Map([...d].filter(([k]) => ['r', 'l', 'n', 'p', 'm', 'a'].includes(k)));
        if (!m.has('r')) m.set('r', 'heading');
        if (m.get('r') === 'heading') m.set('l', m.get('l') || 1);
        m.set('t', l.missing_text || l.text);
        if ((l.missing_after ?? null) !== null) m.set('after', l.missing_after);
        else m.set('before', l.missing_before ?? null);
        missing.push(m);
        continue;
      }
      put(l, d);
    }
    if (L.header !== null) put(L.header, new Map([['r', 'header']]));
    if (L.footer !== null) put(L.footer, new Map([['r', 'pagenum']]));
    if (tocPages.has(n)) {
      for (const l of p.lines) put(l, new Map([['r', 'contents']]));
    } else if ((p.label_type ?? '') === 'ad' || (book.cover !== null && book.cover[0] === L)) {
      for (const l of p.lines) put(l, new Map([['r', L.kind !== 'figure' ? 'other' : 'figure']]));
    }
    for (const l of p.lines) put(l, new Map([['r', 'noise']])); // what nothing took: a stamp, a speck, a line the reading left out
    let kind;
    if (p.labelled && (p.label_type ?? '')) kind = p.label_type;
    else if (tocPages.has(n)) kind = 'contents';
    else if (L.kind === 'figure' || L.kind === 'blank') kind = L.kind;
    else if (opens.has(n)) kind = /** @type {Record<string, string>} */ ({ part: 'part', front: 'other' })[opens.get(n)] ?? 'opening';
    else kind = 'text';
    const printed = n !== null && !apart.has(p.index) ? n : null;
    out.set(p.index, new Map([['n', printed], ['kind', L.kind], ['type', kind], ['lines', lines], ['missing', missing],
      ['toc', [...(p.label_toc ?? [])]]]));
  }
  return out;
}
