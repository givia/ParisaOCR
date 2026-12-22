// Searchable PDF, a port of parisaocr/pdfout.py: the page images with an invisible text layer over
// the recognized lines.
//
// PDF input: a text layer is laid over each read page of the original file; the scans are not
// touched and page rotation is respected. Pages that already carry real text are left as they are.
// Image input: a new PDF with the image as the page and the text layer on top.
//
// One run of text per line, in display (left-to-right visual) order, written in invisible rendering
// mode and stretched to the width of the line on the page, as a word processor writes Persian; viewers
// turn display order back into reading order when searching or copying. The font is Vazirmatn (SIL
// Open Font License 1.1): its glyphs are never drawn, only their Unicode mapping is used. As reportlab
// does, each character is one glyph from the font's cmap, not shaped. pdf-lib reads and writes the PDF.

import { PDFDocument, PDFString } from '../vendor/pdf-lib/pdf-lib.esm.min.js';
import { loadPdf } from './pdfload.js';
import { toDisplay } from './bidi.js';
import { stripText, textStamps } from './pdfcontent.js';

/** @typedef {import('./ttf.js').Font} Font */
/** @typedef {{ bbox: number[], text: string }} LayerLine */

const FONT_NAME = 'ParisaOCR-Vazirmatn';

/** A number as PDF writes it. @param {number} x */
const num = (x) => {
  const s = (Math.round(x * 1000) / 1000).toFixed(3).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
};

/**
 * The font, embedded once per document: a Type0 font with Identity-H encoding (two bytes a glyph),
 * the whole TrueType file, the glyph widths the text uses, and a ToUnicode map for searching.
 */
class LayerFont {
  /** @param {PDFDocument} doc @param {Font} font */
  constructor(doc, font) {
    this.doc = doc;
    this.font = font;
    /** @type {Map<number, number>} glyph -> the character it stands for */
    this.used = new Map();
    this.ref = doc.context.nextRef();
  }

  /** Glyph codes of TEXT as a hex string, and its width at size 1. @param {string} text */
  encode(text) {
    let hex = '', width = 0;
    for (const ch of text) {
      const cp = /** @type {number} */ (ch.codePointAt(0));
      const g = this.font.glyph(cp);
      if (g && !this.used.has(g)) this.used.set(g, cp);
      hex += g.toString(16).padStart(4, '0');
      width += this.font.advance(g);
    }
    return { hex, width: width / this.font.unitsPerEm };
  }

  /** Write the font's objects: after all pages, when the glyphs used are known. */
  finish() {
    const { doc, font } = this;
    const ctx = doc.context;
    const k = 1000 / font.unitsPerEm;
    const file = ctx.flateStream(font.bytes, { Length1: font.bytes.length });
    const descriptor = ctx.obj({
      Type: 'FontDescriptor', FontName: FONT_NAME, Flags: 4,
      FontBBox: font.bbox.map((x) => Math.round(x * k)), ItalicAngle: 0,
      Ascent: Math.round(font.ascent * k), Descent: Math.round(font.descent * k),
      CapHeight: Math.round(font.capHeight * k), StemV: 80, FontFile2: ctx.register(file),
    });
    const gids = [...this.used.keys()].sort((a, b) => a - b);
    const widths = [];
    for (const g of gids) widths.push(g, [Math.round(font.advance(g) * k)]);
    const cid = ctx.obj({
      Type: 'Font', Subtype: 'CIDFontType2', BaseFont: FONT_NAME,
      CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
      FontDescriptor: ctx.register(descriptor), W: widths, DW: Math.round(font.advance(0) * k), CIDToGIDMap: 'Identity',
    });
    const utf16 = (/** @type {number} */ cp) => String.fromCodePoint(cp).split('').map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('');
    const entries = gids.map((g) => `<${g.toString(16).padStart(4, '0')}> <${utf16(/** @type {number} */ (this.used.get(g)))}>`);
    let cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'
      + '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n'
      + '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
    for (let i = 0; i < entries.length; i += 100) {
      const chunk = entries.slice(i, i + 100);
      cmap += `${chunk.length} beginbfchar\n${chunk.join('\n')}\nendbfchar\n`;
    }
    cmap += 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';
    const toUnicode = ctx.flateStream(new TextEncoder().encode(cmap));
    ctx.assign(this.ref, ctx.obj({
      Type: 'Font', Subtype: 'Type0', BaseFont: FONT_NAME, Encoding: 'Identity-H',
      DescendantFonts: [ctx.register(cid)], ToUnicode: ctx.register(toUnicode),
    }));
  }
}

/**
 * The content-stream operators of one page's invisible text (draw_lines).
 * @param {LayerFont} lf @param {string} fontKey the font's name in the page resources
 * @param {LayerLine[]} lines boxes in image pixels
 * @param {number} scaleX @param {number} scaleY points per image pixel @param {number} pageHeight in points
 * @param {boolean} [visible] draw the layer in red, to check its placement
 */
export function layerOps(lf, fontKey, lines, scaleX, scaleY, pageHeight, visible = false) {
  let ops = '';
  for (const line of lines) {
    const text = (line.text || '').trim();
    if (!text) continue;
    const [x0, y0, x1, y1] = line.bbox;
    const height = (y1 - y0) * scaleY, width = (x1 - x0) * scaleX;
    const size = Math.max(1, 0.75 * height);
    const { hex, width: unit } = lf.encode(toDisplay(text));
    const natural = unit * size;
    if (natural <= 0 || width <= 0) continue;
    ops += `BT ${visible ? '0.85 0 0 rg 0' : '3'} Tr /${fontKey} ${num(size)} Tf ${num((100 * width) / natural)} Tz `
      + `1 0 0 1 ${num(x0 * scaleX)} ${num(pageHeight - y1 * scaleY + 0.2 * height)} Tm <${hex}> Tj ET\n`;
  }
  return ops;
}

/** Matrix taking coordinates on the page as displayed (origin bottom left) to PDF user space. @param {number} rotate @param {number[]} box */
function displayToUser(rotate, [x0, y0, x1, y1]) {
  return { 0: [1, 0, 0, 1, x0, y0], 90: [0, 1, -1, 0, x1, y0], 180: [-1, 0, 0, -1, x1, y1], 270: [0, -1, 1, 0, x0, y1] }[((rotate % 360) + 360) % 360];
}

/**
 * A searchable PDF from page images (images_to_pdf).
 * @param {Font} font
 * @param {{ image: Uint8Array, kind: 'jpg' | 'png', width: number, height: number, dpi?: number[], lines: LayerLine[] }[]} pages
 *   the image file, its size in pixels, its resolution (x, y; 300 when not given) and the lines read on it
 * @returns {Promise<Uint8Array>}
 */
export async function imagesToPdf(font, pages) {
  const doc = await PDFDocument.create();
  doc.setProducer('ParisaOCR web');
  const lf = new LayerFont(doc, font);
  for (const p of pages) {
    let [dx, dy] = p.dpi ?? [300, 300];
    if (!(dx >= 50 && dy >= 50)) dx = dy = 300; // none, or nonsense, in the file header
    const width = (p.width * 72) / dx, height = (p.height * 72) / dy;
    const page = doc.addPage([width, height]);
    const image = p.kind === 'jpg' ? await doc.embedJpg(p.image) : await doc.embedPng(p.image);
    page.drawImage(image, { x: 0, y: 0, width, height });
    addLayer(page, lf, p.lines, width / p.width, height / p.height, height, [1, 0, 0, 1, 0, 0]);
  }
  lf.finish();
  return doc.save({ useObjectStreams: true });
}

/**
 * What text layer a page already carries (page_has_text): null for none (a few letters, a stamp or a
 * page number, do not count), 'like' for a real one, or, given our text of the page, 'unlike' for one
 * in another script than ours: an OCR layer of glyph codes, which finds nothing.
 * @param {string} theirs the page's text as a PDF reader extracts it @param {string} [ours]
 */
export function pageHasText(theirs, ours, minLetters = 100) {
  const letters = (/** @type {string} */ s) => [...s].filter((c) => /\p{L}/u.test(c));
  const a = letters(theirs);
  if (a.length < minLetters) return null;
  const b = letters(ours ?? '');
  if (b.length < 20) return 'like';
  return Math.abs(arabicShare(a) - arabicShare(b)) <= 0.5 ? 'like' : 'unlike';
}

/** @param {string[]} letters */
function arabicShare(letters) {
  return letters.filter((c) => {
    const x = /** @type {number} */ (c.codePointAt(0));
    return (x >= 0x600 && x <= 0x6ff) || (x >= 0x750 && x <= 0x77f) || (x >= 0xfb50 && x <= 0xfdff) || (x >= 0xfe70 && x <= 0xfeff);
  }).length / letters.length;
}

/**
 * The original PDF with an invisible text layer on the given pages (overlay_pdf). TEXT says what to do
 * with a text layer a page already carries: 'skip' leaves such pages alone, except that a layer in
 * another script than ours is replaced; 'add' lays ours over whatever is there; 'replace' lays ours
 * instead of the text of every scan page. Text stamps (the same string drawn over the scan on most
 * pages: a download site's name) are removed from all pages.
 * @param {Font} font @param {Uint8Array} src
 * @param {Map<number, { width: number, height: number, view: number[], rotate: number, lines: LayerLine[], existing?: string }>} pages
 *   by page number (1-based): the rendered image's size in pixels, the box it shows (pdf.js page.view,
 *   in PDF user space), the page's rotation, the lines read on it, and the text the page already has
 *   (pdf.js getTextContent)
 * @param {{ text?: 'skip' | 'add' | 'replace' }} [options]
 * @returns {Promise<{ pdf: Uint8Array, layered: number[], replaced: number[], stamps: Map<string, number> }>}
 */
export async function overlayPdf(font, src, pages, { text = 'skip' } = {}) {
  const doc = await loadPdf(src);
  const lf = new LayerFont(doc, font);
  const all = doc.getPages();
  const info = textStamps(doc);
  const todo = [], replaced = [];
  for (const [n, p] of [...pages].sort((a, b) => a[0] - b[0])) {
    if (!all[n - 1]) continue;
    const has = text !== 'add' ? pageHasText(p.existing ?? '', p.lines.map((l) => l.text).join(' ')) : null;
    if (text === 'skip' && has === 'like') continue;
    if (info.get(n)?.scan && (text === 'replace' || has === 'unlike') && stripText(all[n - 1])) replaced.push(n);
    todo.push(/** @type {[number, typeof p]} */ ([n, p]));
  }
  /** @type {Map<string, number>} */
  const stamps = new Map();
  for (const [n, t] of info) {
    if (!t.stamps.length) continue;
    if (!replaced.includes(n)) stripText(all[n - 1], new Set(t.stamps));
    for (const s of t.stamps) stamps.set(s, (stamps.get(s) ?? 0) + 1);
  }
  for (const [n, p] of todo) {
    const [x0, y0, x1, y1] = p.view;
    const turned = ((p.rotate % 360) + 360) % 180 === 90;
    const w = turned ? y1 - y0 : x1 - x0, h = turned ? x1 - x0 : y1 - y0;
    addLayer(all[n - 1], lf, p.lines, w / p.width, h / p.height, h, displayToUser(p.rotate, p.view));
  }
  lf.finish();
  return { pdf: await doc.save({ useObjectStreams: true }), layered: todo.map(([n]) => n), replaced, stamps };
}

/**
 * @param {import('../vendor/pdf-lib/pdf-lib.esm.min.js').PDFPage} page @param {LayerFont} lf
 * @param {LayerLine[]} lines @param {number} sx @param {number} sy @param {number} h @param {number[]} m
 */
function addLayer(page, lf, lines, sx, sy, h, m) {
  const node = page.node;
  node.normalize(); // the page's own content in q ... Q, so a state it leaves behind cannot move ours
  const key = node.newFontDictionaryKey('ParisaOCR');
  node.setFontDictionary(key, lf.ref);
  const ops = layerOps(lf, key.asString().slice(1), lines, sx, sy, h, globalThis.PARISAOCR_PDF_VISIBLE === true);
  if (!ops) return;
  const ctx = page.doc.context;
  const stream = ctx.flateStream(new TextEncoder().encode(`q ${m.map(num).join(' ')} cm\n${ops}Q\n`));
  node.addContentStream(ctx.register(stream));
}

