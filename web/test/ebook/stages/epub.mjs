// The EPUB stage: epub.write on Python's 5-book.json with meta {"title": "test"} (or, for a dump with inputs, the meta
// Python wrote it with: meta.json), compared with the
// book.epub Python wrote from it: entry names and order, every text entry byte for byte (but the one
// thing Python makes fresh each run, the dcterms:modified date in content.opf), binary entries the same
// bytes. Pictures are not made here: the image callback gives the bytes of Python's picture of that
// name, so what is compared is names, manifest and markup.

import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { revive } from '../../../js/ebook/graph.js';
import { write } from '../../../js/ebook/epub.js';
import { embedded } from '../../../js/ebook/fonts.js';
import { inputs } from '../inputs.mjs';

const FONT_DIR = new URL('../../../../parisaocr/fonts/', import.meta.url);

/** The entries of a ZIP file, in order: [name, bytes]. @param {Uint8Array} buf */
export function unzip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = buf.length - 22;
  while (eocd >= 0 && dv.getUint32(eocd, true) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('not a ZIP file');
  const n = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  /** @type {[string, Uint8Array][]} */
  const out = [];
  for (let i = 0; i < n; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('bad central directory');
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nlen));
    const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
    const raw = buf.subarray(start, start + csize);
    out.push([name, method === 8 ? new Uint8Array(inflateRawSync(raw)) : method === 0 ? raw : (() => { throw new Error(`method ${method}`); })()]);
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

const TEXT = /\.(xhtml|opf|ncx|css|xml)$|^mimetype$/;
/** What Python makes fresh each run: the modification date in content.opf. @param {string} name @param {string} s */
const mask = (name, s) => (name.endsWith('content.opf')
  ? s.replace(/<meta property="dcterms:modified">\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ<\/meta>/, '<meta property="dcterms:modified">DATE</meta>')
  : s);

/** @param {Uint8Array} a @param {Uint8Array} b */
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** @param {string} dir @param {{max?: number}} [opts] */
export async function check(dir, { max = 8 } = {}) {
  return compareEpub(dir, revive(JSON.parse(readFileSync(`${dir}/5-book.json`, 'utf8'))), { max });
}

/** BOOK written as an EPUB here, compared with Python's book.epub. @param {string} dir @param {any} book */
export async function compareEpub(dir, book, { max = 8 } = {}) {
  const meta = inputs(dir).meta ?? { title: 'test' };
  return compareEpubWith(dir, ({ image, fonts }) => write(book, meta, { image, fonts }), { max });
}

/**
 * The EPUB MAKE({image, fonts}) writes (its bytes), compared with Python's book.epub.
 * @param {string} dir @param {(tools: {image: any, fonts: any}) => Promise<Uint8Array>} make
 */
export async function compareEpubWith(dir, make, { max = 8 } = {}) {
  const py = unzip(new Uint8Array(readFileSync(`${dir}/book.epub`)));
  const pyFiles = new Map(py);
  const fonts = await embedded(async (f) => readFileSync(new URL(f, FONT_DIR)));
  /** @type {string[]} */
  const diffs = [];
  let count = 0;
  const diff = (/** @type {string} */ s) => { count++; if (diffs.length < max) diffs.push(s); };
  const image = async (/** @type {any} */ _L, /** @type {any} */ _box, /** @type {number} */ _rot, /** @type {string} */ name) => {
    for (const [ext, type] of [['png', 'image/png'], ['jpg', 'image/jpeg']]) {
      const bytes = pyFiles.get(`OEBPS/images/${name}.${ext}`);
      if (bytes) return { bytes, type };
    }
    diff(`image ${name}: not in Python's EPUB`);
    return { bytes: new Uint8Array(0), type: 'image/jpeg' };
  };
  const js = unzip(await make({ image, fonts }));
  const pyNames = py.map(([n]) => n), jsNames = js.map(([n]) => n);
  if (pyNames.join('\n') !== jsNames.join('\n'))
    diff(`entries: python [${pyNames.join(', ')}] js [${jsNames.join(', ')}]`);
  const dec = new TextDecoder('utf-8', { fatal: true });
  for (const [name, data] of js) {
    const want = pyFiles.get(name);
    if (!want) continue;
    if (TEXT.test(name)) {
      const a = mask(name, dec.decode(want)), b = mask(name, dec.decode(data));
      if (a === b) continue;
      let i = 0;
      while (i < a.length && a[i] === b[i]) i++;
      const line = a.slice(0, i).split('\n').length;
      diff(`${name} line ${line}: python ${JSON.stringify(a.slice(Math.max(0, i - 60), i + 60))} js ${JSON.stringify(b.slice(Math.max(0, i - 60), i + 60))}`);
    } else if (!same(want, data)) diff(`${name}: different bytes (${want.length} vs ${data.length})`);
  }
  return { count, diffs };
}
