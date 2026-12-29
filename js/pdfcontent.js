// Text drawn on a PDF's pages: the stamps a download site draws over every scan, and removing text
// objects. A port of the stamp part of parisaocr/pages.py (page_text, pdf_text_stamps, strip_text) on
// pdf-lib, with a small content-stream reader of our own (pdf-lib writes content streams, it does
// not read them).

import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream } from '../vendor/pdf-lib/pdf-lib.esm.min.js';

/** @typedef {import('../vendor/pdf-lib/pdf-lib.esm.min.js').PDFPage} PDFPage */
/** @typedef {import('../vendor/pdf-lib/pdf-lib.esm.min.js').PDFDocument} PDFDocument */
/**
 * An operand: a number, a name ({ name }), a string (its bytes as latin-1 in { str }), an array, a dict
 * (kept as null: no operator here needs one), or true/false/null.
 * @typedef {number | { name: string } | { str: string } | any[] | boolean | null} Operand
 * @typedef {{ op: string, operands: Operand[], start: number, end: number }} Instruction
 */

const TEXT_OPS = { Tj: 0, "'": 0, '"': 2, TJ: 0 }; // text-showing operators and which operand is the text
const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)));

/**
 * The instructions of a content stream, with the byte range each spans (from its first operand to
 * its operator), so that some can be dropped and the rest kept byte for byte.
 * @param {Uint8Array} b
 * @returns {Instruction[]}
 */
export function parseContent(b) {
  const out = [];
  let i = 0, operands = /** @type {Operand[]} */ ([]), start = -1;
  /** @type {Operand[][]} */
  const stack = [];
  const push = (/** @type {Operand} */ v) => { (stack.length ? stack[stack.length - 1] : operands).push(v); };
  const n = b.length;
  while (i < n) {
    const c = b[i];
    if (WS.has(c)) { i++; continue; }
    if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; } // % comment
    if (start < 0) start = i;
    if (c === 40) { // ( literal string )
      let depth = 1, s = '';
      i++;
      while (i < n && depth > 0) {
        let ch = b[i++];
        if (ch === 92) { // backslash
          const e = b[i++];
          const map = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 };
          if (e in map) ch = /** @type {any} */ (map)[e];
          else if (e >= 48 && e <= 55) {
            let oct = e - 48;
            for (let k = 0; k < 2 && b[i] >= 48 && b[i] <= 55; k++) oct = oct * 8 + b[i++] - 48;
            ch = oct & 255;
          } else if (e === 13) { if (b[i] === 10) i++; continue; } else if (e === 10) continue;
          else ch = e;
        } else if (ch === 40) depth++;
        else if (ch === 41 && --depth === 0) break;
        s += String.fromCharCode(ch);
      }
      push({ str: s });
      continue;
    }
    if (c === 60 && b[i + 1] === 60) { stack.push([]); i += 2; continue; } // << dict
    if (c === 62 && b[i + 1] === 62) { stack.pop(); push(null); i += 2; continue; }
    if (c === 60) { // <hex string>
      let h = '';
      i++;
      while (i < n && b[i] !== 62) { if (!WS.has(b[i])) h += String.fromCharCode(b[i]); i++; }
      i++;
      if (h.length % 2) h += '0';
      let s = '';
      for (let k = 0; k < h.length; k += 2) s += String.fromCharCode(parseInt(h.slice(k, k + 2), 16) || 0);
      push({ str: s });
      continue;
    }
    if (c === 91) { stack.push([]); i++; continue; } // [ array ]
    if (c === 93) { const a = stack.pop() ?? []; push(a); i++; continue; }
    if (c === 123 || c === 125) { i++; continue; }
    let j = i + 1;
    if (c === 47) { while (j < n && !WS.has(b[j]) && !DELIM.has(b[j])) j++; push({ name: latin1(b, i + 1, j) }); i = j; continue; }
    while (j < n && !WS.has(b[j]) && !DELIM.has(b[j])) j++;
    const word = latin1(b, i, j);
    i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) { push(Number(word)); continue; }
    if (word === 'true' || word === 'false' || word === 'null') { push(word === 'true' ? true : word === 'false' ? false : null); continue; }
    if (stack.length) { stack.length = 0; } // an operator inside an unclosed array: broken; recover
    if (word === 'BI') { // inline image: skip its dictionary and data, up to EI
      let k = i;
      while (k < n && !(b[k] === 73 && b[k + 1] === 68 && WS.has(b[k + 2]) && (WS.has(b[k - 1]) || DELIM.has(b[k - 1])))) k++;
      k += 3;
      while (k < n && !(WS.has(b[k - 1]) && b[k] === 69 && b[k + 1] === 73 && (k + 2 >= n || WS.has(b[k + 2]) || DELIM.has(b[k + 2])))) k++;
      i = Math.min(n, k + 2);
      out.push({ op: 'BI', operands: [], start, end: i });
      operands = []; start = -1;
      continue;
    }
    out.push({ op: word, operands, start, end: i });
    operands = []; start = -1;
  }
  return out;
}

/** @param {Uint8Array} b @param {number} i @param {number} j */
function latin1(b, i, j) {
  let s = '';
  for (let k = i; k < j; k++) s += String.fromCharCode(b[k]);
  return s;
}

/** What a text-showing operator draws, as a latin-1 string: a key, readable for a simple font. @param {Instruction} inst */
function shown(inst) {
  const o = inst.operands[/** @type {Record<string, number>} */ (TEXT_OPS)[inst.op]];
  if (Array.isArray(o)) return o.map((x) => (x && typeof x === 'object' && 'str' in x ? x.str : '')).join('');
  return o && typeof o === 'object' && 'str' in o ? o.str : '';
}

/** PDF matrix A followed by B. @param {number[]} a @param {number[]} b */
function mul(a, b) {
  return [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
}

/** The decoded bytes of a page's content, its streams joined. @param {PDFPage} page */
export function pageContent(page) {
  const ctx = page.doc.context;
  const contents = page.node.get(PDFName.of('Contents'));
  const target = contents instanceof PDFRef ? ctx.lookup(contents) : contents;
  const streams = target instanceof PDFArray ? target.asArray().map((r) => ctx.lookup(r)) : [target];
  const parts = [];
  for (const s of streams) {
    if (s instanceof PDFRawStream) parts.push(decodePDFRawStream(s).decode());
    else if (s instanceof PDFStream) parts.push(/** @type {any} */ (s).getContents());
  }
  const total = parts.reduce((t, p) => t + p.length + 1, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; out[o++] = 10; }
  return out;
}

/** A page attribute that may come from an ancestor in the page tree. @param {PDFPage} page @param {string} key */
function inherited(page, key) {
  const ctx = page.doc.context;
  /** @type {any} */
  let node = page.node;
  for (let k = 0; k < 64 && node; k++) {
    const v = node.get(PDFName.of(key));
    if (v !== undefined) return ctx.lookup(v);
    node = ctx.lookup(node.get(PDFName.of('Parent')));
  }
  return undefined;
}

/**
 * What a page shows as text (page_text): { scan: it draws a page-sized image (600+ px wide), over:
 * the strings drawn on top of that image, before: those drawn before it (or without one) that no
 * image covers }. Invisible text (render mode 3, 7) does not count.
 * @param {PDFPage} page
 */
export function pageText(page) {
  const ctx = page.doc.context;
  const box = /** @type {PDFArray | undefined} */ (inherited(page, 'MediaBox'));
  const b = box ? box.asArray().map((v) => /** @type {PDFNumber} */ (ctx.lookup(v)).asNumber()) : [0, 0, 612, 792];
  const area = Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
  const resources = /** @type {PDFDict | undefined} */ (inherited(page, 'Resources'));
  const xobjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  let ctm = [1, 0, 0, 1, 0, 0], mode = 0;
  const stack = [];
  let scan = false, before = /** @type {string[]} */ ([]);
  const over = [];
  for (const inst of parseContent(pageContent(page))) {
    const { op, operands } = inst;
    if (op === 'q') stack.push([ctm, mode]);
    else if (op === 'Q') { const s = stack.pop(); if (s) [ctm, mode] = /** @type {[number[], number]} */ (s); }
    else if (op === 'cm' && operands.length === 6 && operands.every((v) => typeof v === 'number')) ctm = mul(/** @type {number[]} */ (operands), ctm);
    else if (op === 'Tr' && typeof operands[0] === 'number') mode = operands[0];
    else if (op === 'Do' && operands[0] && typeof operands[0] === 'object' && 'name' in operands[0] && xobjects) {
      const xo = xobjects.lookup(PDFName.of(operands[0].name));
      const dict = xo instanceof PDFStream ? xo.dict : null;
      if (dict && dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) {
        const w = dict.lookupMaybe(PDFName.of('Width'), PDFNumber);
        if (w && w.asNumber() >= 600) scan = true;
        const [a, bb, c, d] = ctm;
        if (Math.abs(a * d - bb * c) >= 0.95 * area) before = []; // hidden under it
      }
    } else if (op in TEXT_OPS && mode !== 3 && mode !== 7) {
      const s = shown(inst);
      if (s.trim()) (scan ? over : before).push(s);
    }
  }
  return { scan, over, before };
}

/**
 * The text stamps of a scanned PDF (pdf_text_stamps): strings drawn on top of the page image on at least
 * SHARE of the scan pages that carry a few such strings, and on MIN_PAGES.
 * @param {PDFDocument} doc
 * @returns {Map<number, { scan: boolean, over: string[], before: string[], stamps: string[], other: boolean }>} by page number
 */
export function textStamps(doc, minPages = 3, share = 0.3) {
  /** @type {Map<number, any>} */
  const info = new Map();
  doc.getPages().forEach((page, k) => {
    try { info.set(k + 1, pageText(page)); } catch { info.set(k + 1, { scan: false, over: [], before: ['?'] }); }
  });
  /** @type {Map<string, number>} */
  const counts = new Map();
  let scans = 0;
  for (const t of info.values()) {
    if (t.scan && t.over.length > 0 && t.over.length <= 12) {
      scans++;
      for (const s of new Set(/** @type {string[]} */ (t.over))) counts.set(s, (counts.get(s) ?? 0) + 1);
    }
  }
  const stamps = new Set([...counts].filter(([s, c]) => c >= Math.max(minPages, share * scans) && s.trim().length >= 3).map(([s]) => s));
  for (const t of info.values()) {
    const all = [...t.over, ...t.before];
    t.stamps = [...new Set(all.filter((s) => stamps.has(s)))].sort();
    t.other = all.some((s) => !stamps.has(s));
  }
  return info;
}

/**
 * Remove text objects (BT ... ET) from a page (strip_text): all of them, or those that show one of the
 * strings in ONLY. The rest of the content is kept byte for byte. Returns how many were removed.
 * @param {PDFPage} page @param {Set<string>} [only]
 */
export function stripText(page, only) {
  const bytes = pageContent(page);
  const drop = [];
  let block = -1, dropping = false;
  for (const inst of parseContent(bytes)) {
    if (inst.op === 'BT') { block = inst.start; dropping = only === undefined; }
    if (block < 0) continue;
    if (inst.op in TEXT_OPS && only !== undefined && only.has(shown(inst))) dropping = true;
    if (inst.op === 'ET') {
      if (dropping) drop.push([block, inst.end]);
      block = -1;
    }
  }
  if (!drop.length) return 0;
  const parts = [];
  let at = 0;
  for (const [s, e] of drop) { parts.push(bytes.subarray(at, s)); at = e; }
  parts.push(bytes.subarray(at));
  const out = new Uint8Array(parts.reduce((t, p) => t + p.length + 1, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; out[o++] = 10; }
  const ctx = page.doc.context;
  page.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(out)));
  return drop.length;
}
