// Opening a PDF with pdf-lib, which reads a file's objects in the order they stand in it and keeps the
// last copy of each. A PDF reader goes by the cross-reference table instead, and the two disagree when
// an object stream holds an older copy of an object that the table places elsewhere: some download
// sites' stamping tools leave such files, and pdf-lib then sees pages as they were before the stamp
// (other content streams, other resources) and would write them so. After loading, every object the
// table places at an offset is read again from there.
//
// An encrypted file that opens without a password is decrypted as it is read (pdfcrypt.js), as the Python
// package's pikepdf does; what is written is not encrypted.

import { PDFArray, PDFContext, PDFDict, PDFDocument, PDFName, PDFNumber, PDFParser, PDFRawStream, PDFRef, decodePDFRawStream } from '../vendor/pdf-lib/pdf-lib.esm.min.js';
import { decryptor } from './pdfcrypt.js';

/** @typedef {{ context: PDFContext, clear?: ReturnType<typeof decryptor> extends Promise<infer T> ? T : never, encrypt?: number }} Doc clear: decrypts an object; encrypt: the Encrypt dictionary's object number */

/** @param {Uint8Array} bytes @returns {Promise<PDFDocument>} */
export async function loadPdf(bytes) {
  const secret = await secretOf(bytes);
  /** @type {PDFDocument} */
  let doc;
  if (secret) {
    const p = /** @type {any} */ (PDFParser.forBytesWithOptions(bytes));
    decrypting(p, bytes, secret);
    const context = await p.parseDocument();
    delete context.trailerInfo.Encrypt;
    if (secret.encrypt) context.delete(PDFRef.of(secret.encrypt));
    doc = new /** @type {any} */ (PDFDocument)(context, true, false);
  } else {
    try {
      doc = await PDFDocument.load(bytes, { updateMetadata: false });
    } catch (e) {
      throw /encrypted/.test(String(e)) ? new Error('رمزگذاری این PDF خوانده نشد') : e;
    }
  }
  try {
    followXref({ context: doc.context, ...secret }, bytes);
  } catch (e) {
    console.warn('cross-reference table not followed:', e);
  }
  return doc;
}

/** How BYTES are encrypted, or null if they are not (or it cannot be told). @param {Uint8Array} bytes */
async function secretOf(bytes) {
  let trailer, enc, encrypt = 0;
  const doc = { context: PDFContext.create() };
  try {
    trailer = xrefEntries(doc, bytes);
    enc = trailer.encrypt;
    if (enc instanceof PDFRef) {
      encrypt = enc.objectNumber;
      const p = parserAt(doc, bytes, /** @type {any} */ (trailer.entries.get(encrypt)).offset);
      p.parseIndirectObjectHeader();
      p.skipWhitespaceAndComments();
      enc = p.parseObject();
    }
  } catch { return null; }
  if (!(enc instanceof PDFDict)) return null;
  const id = trailer.id instanceof PDFArray ? /** @type {any} */ (trailer.id.get(0)).asBytes() : new Uint8Array();
  return { clear: await decryptor(enc, id), encrypt };
}

/** Make parser P give every indirect object decrypted. @param {any} p @param {Uint8Array} bytes @param {any} secret */
function decrypting(p, bytes, { clear, encrypt }) {
  const header = p.parseIndirectObjectHeader.bind(p), object = p.parseObject.bind(p);
  /** @type {PDFRef | null} */
  let ref = null; // of the object that comes next; its parts are read by the same function
  p.parseIndirectObjectHeader = () => (ref = header());
  p.parseObject = () => {
    const mine = ref;
    ref = null;
    const o = object();
    if (!mine || mine.objectNumber === encrypt) return o;
    return clear(o, mine.objectNumber, mine.generationNumber, () => {
      // a stream whose length is not known yet is read up to "endstream", without the line end before
      // it, which may have been its last bytes: AES has whole blocks of 16
      const end = p.bytes.offset() - 'endstream'.length, c = o.contents;
      for (let cut = 0; cut <= 2; cut++) {
        const from = end - cut - c.length;
        if (from >= 0 && c.every((/** @type {number} */ v, /** @type {number} */ i) => bytes[from + i] === v)) return bytes.slice(from, end - ((end - from) % 16));
      }
      return c;
    });
  };
}

/** DATA of a cross-reference stream with its PNG predictor undone, which pdf-lib leaves in. @param {Uint8Array} data @param {PDFDict} dict */
function unpredicted(data, dict) {
  let parms = dict.get(PDFName.of('DecodeParms'));
  if (parms instanceof PDFArray) parms = parms.get(parms.size() - 1);
  const num = (/** @type {string} */ key) => { const v = parms instanceof PDFDict ? parms.get(PDFName.of(key)) : null; return v instanceof PDFNumber ? v.asNumber() : 1; };
  if (num('Predictor') < 10) return data;
  const n = num('Columns'), rows = Math.floor(data.length / (n + 1)), out = new Uint8Array(rows * n);
  for (let r = 0; r < rows; r++) {
    const kind = data[r * (n + 1)];
    for (let c = 0; c < n; c++) {
      const at = r * n + c, left = c ? out[at - 1] : 0, up = r ? out[at - n] : 0, corner = c && r ? out[at - n - 1] : 0;
      const p = left + up - corner, a = Math.abs(p - left), b = Math.abs(p - up), d = Math.abs(p - corner);
      out[at] = data[r * (n + 1) + 1 + c] + [0, left, up, (left + up) >> 1, a <= b && a <= d ? left : b <= d ? up : corner][kind];
    }
  }
  return out;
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

/** A parser over the file that builds objects in DOC's context. @param {Doc} doc @param {Uint8Array} bytes @param {number} at */
function parserAt(doc, bytes, at) {
  const p = /** @type {any} */ (PDFParser.forBytesWithOptions(bytes));
  p.context = doc.context;
  p.bytes.moveTo(at);
  if (doc.clear) decrypting(p, bytes, doc);
  return p;
}

/**
 * The file's cross-reference entries: object number -> { offset } (an object in the file) or null
 * (in an object stream, or free); the newest section wins. With the trailer's Encrypt and ID.
 * @param {Doc} doc @param {Uint8Array} b
 */
function xrefEntries(doc, b) {
  /** @type {Map<number, { offset: number, gen: number } | null>} */
  const entries = new Map();
  const seen = new Set();
  /** @type {any} */
  let encrypt, id;
  /** @param {PDFDict} dict @param {string} key */
  const num = (dict, key) => { const v = dict.get(PDFName.of(key)); return v instanceof PDFNumber ? v.asNumber() : null; };
  /** @param {number} at */
  const stream = (at) => {
    const p = parserAt(doc, b, at);
    p.parseIndirectObjectHeader();
    p.skipWhitespaceAndComments();
    const obj = p.parseObject();
    if (!(obj instanceof PDFRawStream)) throw new Error(`no cross-reference stream at ${at}`);
    const list = (/** @type {string} */ key) => { const v = obj.dict.get(PDFName.of(key)); return v instanceof PDFArray ? v.asArray().map((x) => /** @type {PDFNumber} */ (x).asNumber()) : null; };
    const data = unpredicted(decodePDFRawStream(obj).decode(), obj.dict), w = list('W') ?? [], index = list('Index') ?? [0, num(obj.dict, 'Size') ?? 0];
    let i = 0;
    const field = (/** @type {number} */ k, /** @type {number} */ or) => { let v = w[k] ? 0 : or; for (let j = 0; j < w[k]; j++) v = v * 256 + data[i++]; return v; };
    for (let k = 0; k < index.length; k += 2) {
      for (let n = index[k]; n < index[k] + index[k + 1] && i < data.length; n++) {
        const type = field(0, 1), offset = field(1, 0), gen = field(2, 0);
        if (!entries.has(n)) entries.set(n, type === 1 ? { offset, gen } : null);
      }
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
    encrypt ??= trailer.get(PDFName.of('Encrypt'));
    id ??= trailer.get(PDFName.of('ID'));
    at = num(trailer, 'Prev');
  }
  return { entries, encrypt, id };
}

/** @param {Doc} doc @param {Uint8Array} bytes */
function followXref(doc, bytes) {
  const ctx = doc.context;
  // only files with object streams can hold a second copy of an object out of order
  const hasObjStm = ctx.enumerateIndirectObjects().some(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of('Type')) === PDFName.of('ObjStm'));
  if (!hasObjStm && !findObjStm(bytes)) return;
  const { entries } = xrefEntries(doc, bytes);
  for (const [n, e] of entries) {
    if (!e || n === 0 || n === doc.encrypt) continue;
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
