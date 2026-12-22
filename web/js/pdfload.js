// Opening a PDF with pdf-lib, which reads a file's objects in the order they stand in it and keeps the
// last copy of each. A PDF reader goes by the cross-reference table instead, and the two disagree when
// an object stream holds an older copy of an object that the table places elsewhere: some download
// sites' stamping tools leave such files, and pdf-lib then sees pages as they were before the stamp
// (other content streams, other resources) and would write them so. After loading, every object the
// table places at an offset is read again from there.

import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFParser, PDFRawStream, PDFXRefStreamParser } from '../vendor/pdf-lib/pdf-lib.esm.min.js';

/** @param {Uint8Array} bytes @returns {Promise<PDFDocument>} */
export async function loadPdf(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  try {
    followXref(doc, bytes);
  } catch (e) {
    console.warn('cross-reference table not followed:', e);
  }
  return doc;
}

/** @param {Uint8Array} b @param {number} at @param {string} word */
const startsWith = (b, at, word) => [...word].every((c, k) => b[at + k] === c.charCodeAt(0));

/** @param {Uint8Array} b @returns {number | null} */
function lastStartxref(b) {
  for (let i = b.length - 9; i >= Math.max(0, b.length - 4096); i--) {
    if (startsWith(b, i, 'startxref')) {
      let j = i + 9, s = '';
      while (j < b.length && (b[j] < 48 || b[j] > 57)) j++;
      while (j < b.length && b[j] >= 48 && b[j] <= 57) s += String.fromCharCode(b[j++]);
      return s ? Number(s) : null;
    }
  }
  return null;
}

/** A parser over the file that builds objects in DOC's context. @param {PDFDocument} doc @param {Uint8Array} bytes @param {number} at */
function parserAt(doc, bytes, at) {
  const p = /** @type {any} */ (PDFParser.forBytesWithOptions(bytes));
  p.context = doc.context;
  p.bytes.moveTo(at);
  return p;
}

/**
 * The file's cross-reference entries: object number -> { offset } (an object in the file) or null
 * (in an object stream, or free); the newest section wins.
 * @param {PDFDocument} doc @param {Uint8Array} b
 */
function xrefEntries(doc, b) {
  /** @type {Map<number, { offset: number, gen: number } | null>} */
  const entries = new Map();
  const seen = new Set();
  /** @param {PDFDict} dict @param {string} key */
  const num = (dict, key) => { const v = dict.get(PDFName.of(key)); return v instanceof PDFNumber ? v.asNumber() : null; };
  /** @param {number} at */
  const stream = (at) => {
    const p = parserAt(doc, b, at);
    p.parseIndirectObjectHeader();
    p.skipWhitespaceAndComments();
    const obj = p.parseObject();
    if (!(obj instanceof PDFRawStream)) throw new Error(`no cross-reference stream at ${at}`);
    for (const e of PDFXRefStreamParser.forStream(obj).parseEntries()) {
      const n = e.ref.objectNumber;
      if (!entries.has(n)) entries.set(n, e.deleted || e.inObjectStream ? null : { offset: e.offset, gen: e.ref.generationNumber });
    }
    return obj.dict;
  };
  let at = lastStartxref(b);
  while (at !== null && !seen.has(at) && at < b.length) {
    seen.add(at);
    /** @type {PDFDict} */
    let trailer;
    if (startsWith(b, at, 'xref')) {
      let i = at + 4;
      const line = () => {
        while (i < b.length && (b[i] === 10 || b[i] === 13 || b[i] === 32)) i++;
        let s = '';
        while (i < b.length && b[i] !== 10 && b[i] !== 13) s += String.fromCharCode(b[i++]);
        return s.trim();
      };
      for (;;) {
        const head = line();
        if (head.startsWith('trailer') || !head) { i -= head.length - 7; break; }
        const [first, count] = head.split(/\s+/).map(Number);
        for (let k = 0; k < count; k++) {
          const [off, gen, kind] = line().split(/\s+/);
          if (!entries.has(first + k)) entries.set(first + k, kind === 'n' ? { offset: Number(off), gen: Number(gen) } : null);
        }
      }
      const p = parserAt(doc, b, i);
      p.skipWhitespaceAndComments();
      trailer = p.parseObject();
      const hybrid = num(trailer, 'XRefStm');
      if (hybrid !== null) stream(hybrid);
    } else {
      trailer = stream(at);
    }
    at = num(trailer, 'Prev');
  }
  return entries;
}

/** @param {PDFDocument} doc @param {Uint8Array} bytes */
function followXref(doc, bytes) {
  const ctx = doc.context;
  // only files with object streams can hold a second copy of an object out of order
  const hasObjStm = ctx.enumerateIndirectObjects().some(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of('Type')) === PDFName.of('ObjStm'));
  if (!hasObjStm && !findObjStm(bytes)) return;
  const entries = xrefEntries(doc, bytes);
  for (const [n, e] of entries) {
    if (!e || n === 0) continue;
    const p = parserAt(doc, bytes, e.offset);
    let ref;
    try { ref = p.parseIndirectObjectHeader(); } catch { continue; }
    if (ref.objectNumber !== n) continue;
    p.skipWhitespaceAndComments();
    const obj = p.parseObject();
    if (obj instanceof PDFRawStream && [PDFName.of('ObjStm'), PDFName.of('XRef')].includes(/** @type {any} */ (obj.dict.get(PDFName.of('Type'))))) continue;
    ctx.assign(ref, obj);
  }
}

/** @param {Uint8Array} b */
function findObjStm(b) {
  const t = [...'/ObjStm'].map((c) => c.charCodeAt(0));
  outer: for (let i = 0; i < b.length - t.length; i++) {
    for (let k = 0; k < t.length; k++) if (b[i + k] !== t[k]) continue outer;
    return true;
  }
  return false;
}
