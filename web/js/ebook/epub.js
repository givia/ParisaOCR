// EPUB 3 writer: one XHTML file per chapter, popup footnotes, right-to-left, an embedded font
// (parisaocr/ebook/epub.py).
//
// Footnotes are `<aside epub:type="footnote">` at the end of their chapter, referenced by
// `<a epub:type="noteref">`, and renumbered through each chapter (the print numbered them per page).
// Printed page numbers become `epub:type="pagebreak"` anchors listed in the navigation's page-list,
// with the print edition's ISBN as `dc:source` when the front matter prints one. Figures are cropped
// from the page images: bilevel scans as PNG, greyscale and colour as JPEG. Tables are images by
// default: the OCR of their numbers is not reliable enough to typeset them.
//
// The port differs from the Python in what it touches outside the book: it returns the EPUB file as
// bytes instead of writing it; the page images are not kept in the browser, so pictures come from the
// caller's `image(layout, box, rotate, name)`, and the font bytes from the caller too (fonts.js).

import { RULES } from './rules.js';
import { WS, strip } from './py.js';
import { faNum } from './textutil.js';

/**
 * @typedef {Record<string, Record<string, [string, Uint8Array]>>} Families  fonts.embedded()
 * @typedef {(layout: any, box: number[] | null, rotate: number, name: string) =>
 *   Promise<{bytes: Uint8Array, type: string}>} ImageFn
 *   A picture of LAYOUT.page: the stamps burned into the scan (page.stamps) painted out in white with a
 *   2 px margin, BOX of it (x0, y0, x1, y1, clipped to the image), turned ROTATE degrees counterclockwise
 *   (expanding, white fill); a black-and-white scan as PNG (type "image/png"), others as JPEG quality 82
 *   ("image/jpeg"). NAME is the file name it gets (without extension), for callers that keep pictures.
 */

/** @param {Families} families */
export function fontCss(families) {
  const faces = [];
  for (const [family, weights] of Object.entries(families))
    for (const [weight, [name]] of Object.entries(weights))
      faces.push(`@font-face { font-family: "${family}"; font-weight: ${weight}; font-style: normal; src: url("fonts/${name}"); }`);
  const body = Object.keys(families).map((f) => `"${f}"`).join(', ');
  return faces.join('\n') + `\nbody { font-family: ${body}, sans-serif; }\n`;
}

export const CSS = `body { text-align: justify; line-height: 1.85; margin: 0 3%; }
p { margin: 0; text-indent: 1.4em; }
h1 { font-size: 1.45em; font-weight: bold; text-align: center; line-height: 1.6; margin: 2.5em 0 1.2em; }
h1 .label { display: block; font-size: 0.72em; font-weight: normal; margin-bottom: 0.4em; }
h2 { font-size: 1.12em; font-weight: bold; text-align: right; margin: 1.5em 0 0.6em; }
.part { font-size: 1.6em; margin-top: 30%; }
p.byline { text-align: center; text-indent: 0; margin: 0.3em 0; font-size: 0.95em; }
p.byline + p, h1 + p, h2 + p { margin-top: 1em; }
blockquote { margin: 0.8em 1.8em; font-size: 0.93em; }
blockquote p { text-indent: 0; }
blockquote p + p { text-indent: 1.4em; }
.verse { margin: 1em 0; }
p.beyt { text-indent: 0; text-align: center; }
.poem { margin: 1em 0; }
.poem .stanza { margin: 0 0 1em; }
.poem p { text-indent: 0; text-align: right; }
.poem p[dir="ltr"] { text-align: left; }
p.beyt span.m { display: inline-block; width: 47%; text-align: center; }
p.caption { text-align: center; text-indent: 0; font-size: 0.9em; margin: 0.4em 0; }
p.sep { text-align: center; text-indent: 0; margin: 1em 0; }
p.sign { text-align: left; text-indent: 0; margin: 0.4em 0; }
p.gap { text-align: center; text-indent: 0; margin: 1.2em 0; color: #666; }
figure { margin: 1.2em 0; text-align: center; page-break-inside: avoid; }
figure img { max-width: 100%; }
figcaption { font-size: 0.88em; text-align: center; margin-top: 0.4em; }
table { border-collapse: collapse; margin: 1em auto; font-size: 0.9em; }
td { border: 1px solid #888; padding: 0.2em 0.5em; text-align: center; }
p.bib { text-indent: -2em; padding-right: 2em; margin: 0.35em 0; text-align: right; }
p.bib[dir="ltr"] { text-indent: -2em; padding-left: 2em; padding-right: 0; text-align: left; }
p.bib .author { font-weight: bold; }
p.bib.more { margin-top: 0; }
a.noteref { text-decoration: none; }
sup { font-size: 0.7em; line-height: 0; }
hr.notes { margin: 2em 30% 0.8em 0; border: none; border-top: 1px solid #999; }
aside { font-size: 0.86em; margin: 0.3em 0; }
aside p { text-indent: 0; }
aside a.back { text-decoration: none; }
.titlepage { text-align: center; margin-top: 12%; }
.titlepage p { text-indent: 0; margin: 0.5em 0; }
.cover { text-align: center; margin: 0; }
.cover img { max-width: 100%; max-height: 100%; }
`;

/** @param {{lang: string, title: string, bodyAttrs: string, body: string}} f */
const XHTML = ({ lang, title, bodyAttrs, body }) => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}" dir="rtl">
<head>
<meta charset="utf-8"/>
<title>${title}</title>
<link rel="stylesheet" type="text/css" href="../style.css"/>
</head>
<body${bodyAttrs}>
${body}
</body>
</html>
`;

/** html.escape(s, quote=False). @param {string} s */
export const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** html.escape(s, quote=True). @param {string} s */
export const attr = (s) => esc(s).replaceAll('"', '&quot;').replaceAll("'", '&#x27;');

const TAG = /<[^>]+>/g;
/** isinstance(x, PageMark): a PdfMark is one too. @param {any} x */
const isPageMark = (x) => x?.$type === 'PageMark' || x?.$type === 'PdfMark';
const pad = (/** @type {number} */ n, /** @type {number} */ w) => String(n).padStart(w, '0');
const utf8 = (/** @type {string} */ s) => new TextEncoder().encode(s);
/** dict.get(k, d) on the metadata. @param {Record<string, any>} m @param {string} k @param {any} d */
const get = (m, k, d) => (k in m ? m[k] : d);

class Writer {
  /**
   * @param {any} book @param {Record<string, any>} meta
   * @param {{image: ImageFn, fonts: Families, tables?: string, anchors?: boolean}} opts
   */
  constructor(book, meta, { image, fonts, tables = 'image', anchors = false, unzipped = false }) {
    this.book = book;
    this.unzipped = unzipped; // the files (path inside OEBPS -> bytes) rather than the EPUB: the page's preview
    this.anchors = anchors; // the review panel's copy: an anchor where each PDF page's content begins
    this.meta = meta;
    this.lang = get(meta, 'language', 'fa');
    this.tables = tables;
    this.imageFn = image;
    this.families = fonts;
    /** @type {Map<string, Uint8Array>} path inside OEBPS -> bytes */
    this.files = new Map();
    /** @type {Map<string, string>} path inside OEBPS -> media type */
    this.images = new Map();
    /** @type {[string, string][]} (label, href) */
    this.pages = [];
    /** @type {[string, string, [string, string][], string][]} (title, href, [(title, href)], part) */
    this.nav = [];
    this.href = '';
    this.figno = 0;
    /** @type {string | null} */
    this.cover = null;
    /** @type {string[]} */
    this.fonts = [];
  }

  // -- images --
  /** A picture of the page (BOX of it, turned ROTATE degrees), as images/NAME.png or .jpg. */
  async image(/** @type {any} */ layout, /** @type {any} */ box, /** @type {number} */ rotate, /** @type {string} */ name) {
    const { bytes, type } = await this.imageFn(layout, box, rotate, name);
    const ext = type === 'image/png' ? 'png' : 'jpg';
    const path = `images/${name}.${ext}`;
    this.files.set(path, bytes);
    this.images.set(path, type);
    return path;
  }

  // -- inline content --
  /** @param {any[]} items @param {any[]} refs */
  inline(items, refs) {
    const out = [];
    for (const x of items) {
      if (x === '\n') out.push('<br/>');
      else if (typeof x === 'string') out.push(esc(x));
      else if (x?.$type === 'Span') out.push(`<span dir="ltr" lang="en">${esc(x.text)}</span>`);
      else if (x?.$type === 'NoteRef') {
        refs.push(x.note);
        const k = faNum(refs.length);
        out.push(`<sup><a class="noteref" epub:type="noteref" role="doc-noteref" id="r-${x.note.id}" `
                 + `href="#${x.note.id}">${k}</a></sup>`);
      } else if (x?.$type === 'PdfMark') {
        if (this.anchors) out.push(this.pdfAnchor([x.number]));
      } else if (x?.$type === 'PageMark') out.push(this.pagebreak(x.number));
    }
    return strip(out.join(''));
  }

  /** @param {number[]} pdfs */
  pdfAnchor(pdfs) {
    return pdfs.map((p) => `<span id="pdf-${p}"></span>`).join('');
  }

  /** @param {number} n */
  pagebreak(n) {
    const pid = `page-${n}`;
    this.pages.push([faNum(n), `${this.href}#${pid}`]);
    return `<span epub:type="pagebreak" role="doc-pagebreak" id="${pid}" aria-label="${faNum(n)}"></span>`;
  }

  // -- blocks --
  /** @param {any} chapter @param {any[]} refs @param {[string, string][]} sections */
  async blocks(chapter, refs, sections) {
    /** @type {string[]} */
    const out = [];
    let i = 0;
    const bl = chapter.blocks;
    while (i < bl.length) {
      const b = bl[i];
      const k = b.kind;
      const ltr = b.ltr ? ' dir="ltr" lang="en"' : '';
      const start = out.length; // the panel's anchors go in front of the block's own markup (`pdfAnchor`)
      const pre = this.anchors && b.anchors?.length && k !== 'quote' ? this.pdfAnchor(b.anchors) : '';
      if (k === 'p') out.push(`<p${ltr}>${this.inline(b.items, refs)}</p>`);
      else if (k === 'quote') {
        const group = [];
        while (i < bl.length && bl[i].kind === 'quote') {
          const q = bl[i];
          const qd = q.ltr ? ' dir="ltr" lang="en"' : '';
          const anchor = this.anchors ? this.pdfAnchor(q.anchors) : '';
          group.push(`<p${qd}>${anchor}${this.inline(q.items, refs)}</p>`);
          i++;
        }
        out.push('<blockquote>\n' + group.join('\n') + '\n</blockquote>');
        continue;
      } else if (k === 'verse') {
        const half = (/** @type {any} */ x) => (Array.isArray(x) ? this.inline(x, refs) : esc(x)); // a list: with note markers
        const rows = b.rows.map(([a, c]) => `<p class="beyt"><span class="m">${half(a)}</span> <span class="m">${half(c)}</span></p>`).join('\n');
        out.push(`<div class="verse">\n${rows}\n</div>`);
      } else if (k === 'poem') {
        const stanzas = [];
        let cur = [];
        for (const row of [...b.rows, '']) {
          if (row === '') {
            if (cur.length) stanzas.push('<div class="stanza">\n' + cur.join('\n') + '\n</div>');
            cur = [];
          } else if (row.every(isPageMark)) {
            cur.push(this.inline(row, refs)); // a page break between two lines
          } else {
            const d = row.some((/** @type {any} */ x) => x?.$type === 'Span') ? ' dir="ltr" lang="en"' : '';
            cur.push(`<p${d}>${this.inline(row, refs)}</p>`);
          }
        }
        out.push('<div class="poem">\n' + stanzas.join('\n') + '\n</div>');
      } else if (k === 'h2') {
        const sid = `s${sections.length + 1}`;
        const text = this.inline(b.items, refs);
        sections.push([text.replace(TAG, ''), `${this.href}#${sid}`]);
        out.push(`<h2 id="${sid}">${text}</h2>`);
      } else if (['byline', 'caption', 'gap', 'sign'].includes(k)) {
        out.push(`<p class="${k}">${this.inline(b.items, refs)}</p>`);
      } else if (k === 'sep') out.push('<p class="sep">* * *</p>');
      else if (k === 'mark') out.push(this.inline(b.items, refs));
      else if (k === 'bib') {
        const more = b.lead ? '' : ' more';
        const lead = b.lead ? `<span class="author">${esc(b.lead)}</span> ` : '';
        out.push(`<p class="bib${more}"${ltr}>${lead}${this.inline(b.items, refs)}</p>`);
      } else if (k === 'table' && (b.mode || this.tables) === 'html') {
        const rows = b.rows.map((/** @type {string[]} */ r) => '<tr>' + r.map((c) => `<td>${esc(c)}</td>`).join('') + '</tr>').join('\n');
        const cap = b.items.length ? `<caption>${this.inline(b.items, refs)}</caption>\n` : '';
        out.push(`<table>\n${cap}${rows}\n</table>`);
      } else if (k === 'table' || k === 'figure') {
        const [L, box, rot] = b.image;
        this.figno++;
        const src = await this.image(L, box, rot, `fig${pad(this.figno, 3)}`);
        const cap = b.items.length ? this.inline(b.items, refs) : '';
        const alt = strip(cap.replace(TAG, ' ').split('  ')[0]) || (k === 'table' ? 'جدول' : 'تصویر');
        const figcap = cap ? `\n<figcaption>${cap}</figcaption>` : '';
        out.push(`<figure>\n<img src="../${src}" alt="${attr(alt)}"/>${figcap}\n</figure>`);
      } else if (k === 'lines') {
        out.push('<div class="titlepage">\n' + b.rows.map((/** @type {string} */ r) => `<p>${esc(r)}</p>`).join('\n') + '\n</div>');
      }
      if (pre) {
        if (out.length > start) out[start] = pre + out[start];
        else out.push(pre);
      }
      i++;
    }
    return out;
  }

  /** @param {any[]} refs @param {any} chapter */
  notes(refs, chapter) {
    const out = [];
    if (refs.length) out.push('<hr class="notes"/>');
    refs.forEach((note, j) => {
      const d = note.ltr ? ' dir="ltr" lang="en"' : '';
      out.push(`<aside epub:type="footnote" role="doc-footnote" id="${note.id}"${d}>`
               + `<p><a class="back" href="#r-${note.id}">${faNum(j + 1)}.</a> ${esc(note.text)}</p></aside>`);
    });
    for (const note of chapter.notes.filter((/** @type {any} */ n) => !refs.includes(n))) {
      const d = note.ltr ? ' dir="ltr" lang="en"' : '';
      out.push(`<p class="caption"${d}>${esc(note.text)}</p>`);
    }
    return out;
  }

  /** @param {any} chapter @param {number} index */
  async chapterFile(chapter, index) {
    const name = chapter.kind === 'front' ? 'front' : `ch${pad(index, 2)}`;
    this.href = `text/${name}.xhtml`;
    /** @type {any[]} */
    const refs = [];
    /** @type {[string, string][]} */
    const sections = [];
    let body = [];
    let attrs;
    if (chapter.kind === 'front') {
      body.push(...await this.blocks(chapter, refs, sections));
      attrs = ' epub:type="frontmatter"';
    } else if (chapter.kind === 'part') {
      body.push(`<section epub:type="part" role="doc-part">\n<h1 class="part">${esc(chapter.title)}</h1>`);
      body.push(...await this.blocks(chapter, refs, sections));
      body.push(...this.notes(refs, chapter)); // a part with text of its own may have notes too
      body.push('</section>');
      attrs = ' epub:type="bodymatter"';
    } else {
      const label = chapter.label ? `<span class="label">${esc(chapter.label)}</span> ` : '';
      const heading = chapter.heading?.length ? this.inline(chapter.heading, refs) : esc(chapter.title);
      body.push(`<section epub:type="chapter" role="doc-chapter">${label || heading || !RULES.untitled ? `\n<h1>${label}${heading}</h1>` : ''}`); // `rules.js`, untitled
      body.push(...await this.blocks(chapter, refs, sections));
      body.push(...this.notes(refs, chapter));
      body.push('</section>');
      attrs = ' epub:type="bodymatter"';
    }
    const title = chapter.title || get(this.meta, 'title', '');
    this.files.set(this.href, utf8(XHTML({ lang: this.lang, title: esc(title), bodyAttrs: attrs, body: body.join('\n') })));
    if (chapter.kind !== 'front')
      this.nav.push([chapter.title || (RULES.untitled ? title || 'متن' : ''), this.href, sections, chapter.kind === 'part' ? chapter.title : chapter.part]);
    return this.href;
  }

  // -- package --
  /** The EPUB file. */
  async write() {
    const { book, meta } = this;
    this.figno = 0;
    const spine = [];
    if (book.cover) {
      const [L] = book.cover;
      this.cover = await this.image(L, null, 0, 'cover');
      this.files.set('text/cover.xhtml', utf8(XHTML({
        lang: this.lang, title: esc(get(meta, 'title', '')), bodyAttrs: ' epub:type="cover"',
        body: `<div class="cover"><img src="../${this.cover}" alt="${attr(get(meta, 'title', 'جلد'))}"/></div>`,
      })));
      spine.push('text/cover.xhtml');
    } else this.cover = null;
    let k = 0;
    for (const ch of book.chapters) {
      if (ch.kind !== 'front') k++;
      spine.push(await this.chapterFile(ch, k));
    }
    this.files.set('nav.xhtml', utf8(this.navFile(spine)));
    this.files.set('toc.ncx', utf8(this.ncx(spine)));
    const families = this.families;
    this.files.set('style.css', utf8(fontCss(families) + CSS));
    this.fonts = [];
    for (const weights of Object.values(families)) {
      for (const [name, data] of Object.values(weights)) {
        this.files.set(`fonts/${name}`, data);
        this.fonts.push(name);
      }
    }
    this.files.set('content.opf', utf8(this.opf(spine)));
    if (this.unzipped) return this.files;

    /** @type {ZipEntry[]} */
    const entries = [
      { name: 'mimetype', data: utf8('application/epub+zip'), deflate: false, date: new Date(1980, 0, 1) },
      { name: 'META-INF/container.xml', data: utf8(CONTAINER) },
    ];
    for (const [path, data] of this.files) entries.push({ name: `OEBPS/${path}`, data });
    return zip(entries);
  }

  /** @param {string[]} spine */
  navFile(spine) {
    /** @type {string[]} */
    const items = [];
    /** @type {string | null} */
    let partOpen = null;
    let openedAt = 0;
    const closePart = () => {
      if (items.length === openedAt) { // a part with no chapters under it: no empty <ol> (epubcheck RSC-005)
        const last = items[items.length - 1];
        items[items.length - 1] = (last.endsWith('<ol>') ? last.slice(0, -4) : last) + '</li>';
      } else items.push('</ol></li>');
    };
    for (const [title, href, sections, part] of this.nav) {
      if (part !== partOpen) {
        if (partOpen) closePart();
        partOpen = part;
        if (part && part === title) { // the part's own title page, and the headings of its own text (a part
          // whose chapters are headings inside it would otherwise show no chapters at all)
          items.push(`<li><a href="${href}">${esc(part)}</a><ol>`);
          openedAt = items.length;
          items.push(...sections.map(([t, h]) => `<li><a href="${h}">${esc(t)}</a></li>`));
          continue;
        }
        if (part) {
          items.push(`<li><span>${esc(part)}</span><ol>`);
          openedAt = items.length;
        }
      }
      let sub = '';
      if (sections.length) sub = '<ol>' + sections.map(([t, h]) => `<li><a href="${h}">${esc(t)}</a></li>`).join('') + '</ol>';
      items.push(`<li><a href="${href}">${esc(title)}</a>${sub}</li>`);
    }
    if (partOpen) closePart();
    if (!items.length) // no chapters found: the book as one entry
      items.push(`<li><a href="${spine[spine.length - 1]}">${esc(get(this.meta, 'title', 'متن'))}</a></li>`);
    const pages = this.pages.map(([label, h]) => `<li><a href="${h}">${esc(label)}</a></li>`).join('\n');
    const first = this.nav.length ? this.nav[0][1] : spine[0];
    const landmarks = [];
    if (this.cover) landmarks.push('<li><a epub:type="cover" href="text/cover.xhtml">جلد</a></li>');
    landmarks.push(`<li><a epub:type="bodymatter" href="${first}">آغاز متن</a></li>`);
    const body = '<nav epub:type="toc" role="doc-toc" id="toc">\n<h1>فهرست</h1>\n<ol>\n' + items.join('\n') + '\n</ol>\n</nav>\n'
      + '<nav epub:type="landmarks" hidden="">\n<ol>\n' + landmarks.join('\n') + '\n</ol>\n</nav>\n'
      + (pages ? `<nav epub:type="page-list" hidden="">\n<ol>\n${pages}\n</ol>\n</nav>` : '');
    return XHTML({ lang: this.lang, title: 'فهرست', bodyAttrs: '', body }).replaceAll('../style.css', 'style.css');
  }

  /** @param {string[]} spine */
  ncx(spine) {
    const points = [];
    let k = 0;
    const nav = this.nav.length ? this.nav : [[get(this.meta, 'title', 'متن'), spine[spine.length - 1], [], '']];
    for (const [title, href, sections] of nav) {
      k++;
      const sub = [];
      for (const [t, h] of /** @type {[string, string][]} */ (sections)) {
        k++;
        sub.push(`<navPoint id="np${k}" playOrder="${k}"><navLabel><text>${esc(t)}</text></navLabel>`
                 + `<content src="${h}"/></navPoint>`);
      }
      points.push(`<navPoint id="np${k - sub.length}" playOrder="${k - sub.length}"><navLabel><text>${esc(title)}</text>`
                  + `</navLabel><content src="${href}"/>${sub.join('')}</navPoint>`);
    }
    return `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="${this.lang}">
<head><meta name="dtb:uid" content="${this.uid}"/><meta name="dtb:depth" content="2"/>
<meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>
<docTitle><text>${esc(get(this.meta, 'title', ''))}</text></docTitle>
<navMap>
${points.join('\n')}
</navMap>
</ncx>
`;
  }

  get uid() {
    return 'urn:uuid:' + uuid5(NAMESPACE_URL, 'ebook:' + get(this.meta, 'title', '') + get(this.meta, 'author', ''));
  }

  /** @param {string[]} spine */
  opf(spine) {
    const m = this.meta;
    const md = [`<dc:identifier id="uid">${this.uid}</dc:identifier>`,
      `<dc:title id="title">${esc(get(m, 'title', 'بی‌عنوان'))}</dc:title>`,
      '<meta refines="#title" property="title-type">main</meta>'];
    if (m.subtitle)
      md.push(`<dc:title id="subtitle">${esc(m.subtitle)}</dc:title>`,
        '<meta refines="#subtitle" property="title-type">subtitle</meta>');
    if (m.author)
      md.push(`<dc:creator id="author">${esc(m.author)}</dc:creator>`,
        '<meta refines="#author" property="role" scheme="marc:relators">aut</meta>');
    for (const [key, role] of [['translator', 'trl'], ['editor', 'edt']]) {
      if (m[key])
        md.push(`<dc:contributor id="${key}">${esc(m[key])}</dc:contributor>`,
          `<meta refines="#${key}" property="role" scheme="marc:relators">${role}</meta>`);
    }
    if (m.publisher) md.push(`<dc:publisher>${esc(m.publisher)}</dc:publisher>`);
    if (m.isbn) md.push(`<dc:source>urn:isbn:${esc(m.isbn)}</dc:source>`);
    md.push(`<dc:language>${this.lang}</dc:language>`);
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z'); // %Y-%m-%dT%H:%M:%SZ, UTC
    md.push(`<meta property="dcterms:modified">${now}</meta>`);
    if (this.cover) md.push('<meta name="cover" content="cover-image"/>');
    const manifest = ['<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
      '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
      '<item id="css" href="style.css" media-type="text/css"/>'];
    manifest.push(...this.fonts.map((f, i) => `<item id="font${i}" href="fonts/${f}" media-type="font/ttf"/>`));
    let i = 0;
    for (const [path, kind] of this.images) {
      const iid = path === this.cover ? 'cover-image' : `img${i}`;
      const props = path === this.cover ? ' properties="cover-image"' : '';
      manifest.push(`<item id="${iid}" href="${path}" media-type="${kind}"${props}/>`);
      i++;
    }
    const ids = [];
    spine.forEach((path, j) => {
      const iid = `x${j}`;
      ids.push(iid);
      manifest.push(`<item id="${iid}" href="${path}" media-type="application/xhtml+xml"/>`);
    });
    const itemrefs = ids.map((x) => `<itemref idref="${x}"/>`).join('\n');
    return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="${this.lang}" dir="rtl">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
${md.join('\n')}
</metadata>
<manifest>
${manifest.join('\n')}
</manifest>
<spine toc="ncx" page-progression-direction="rtl">
${itemrefs}
</spine>
</package>
`;
  }
}

export const CONTAINER = `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`;

const ISBN = new RegExp(`ISBN[:${WS}]*([0-9Xx][0-9Xx\\-]{8,16})`, 'u');

/** The print edition's ISBN, if the front matter prints one. @param {any} book */
export function findIsbn(book) {
  for (const ch of book.chapters) {
    if (ch.kind !== 'front') break;
    for (const b of ch.blocks) {
      for (const row of b.kind === 'lines' ? b.rows : []) {
        const m = ISBN.exec(row);
        if (m) return m[1].replaceAll('-', '');
      }
    }
  }
  return null;
}

/**
 * The EPUB file of BOOK (structure.build's Book) as bytes. META: title, subtitle, author, translator,
 * editor, publisher, isbn (default: the one the front matter prints), language (default "fa").
 * IMAGE gives the pictures (see ImageFn), FONTS the embedded fonts (fonts.embedded). TABLES "html":
 * tables typeset instead of pictured; ANCHORS: also an anchor (id "pdf-N") where the content of each
 * PDF page begins, for the review panel. UNZIPPED: the files (Map: path inside OEBPS -> bytes),
 * not the EPUB.
 * @param {any} book @param {Record<string, any>} meta
 * @param {{image: ImageFn, fonts: Families, tables?: string, anchors?: boolean, unzipped?: boolean}} opts
 * @returns {Promise<any>}
 */
export async function write(book, meta, opts) {
  meta = { ...meta };
  if (!('isbn' in meta)) meta.isbn = findIsbn(book);
  return new Writer(book, meta, opts).write();
}

// -- uuid5 (uuid.uuid5): SHA-1 here, crypto.subtle is missing outside secure contexts --

const NAMESPACE_URL = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';

/** SHA-1 digest. @param {Uint8Array} msg */
export function sha1(msg) {
  const ml = msg.length;
  const len = ((ml + 8) >> 6) * 64 + 64;
  const buf = new Uint8Array(len);
  buf.set(msg);
  buf[ml] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(len - 8, Math.floor(ml / 0x20000000));
  dv.setUint32(len - 4, (ml * 8) >>> 0);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  for (let off = 0; off < len; off += 64) {
    for (let t = 0; t < 16; t++) w[t] = dv.getUint32(off + t * 4);
    for (let t = 16; t < 80; t++) { const x = w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16]; w[t] = (x << 1) | (x >>> 31); }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let t = 0; t < 80; t++) {
      const f = t < 20 ? ((b & c) | (~b & d)) + 0x5a827999
        : t < 40 ? (b ^ c ^ d) + 0x6ed9eba1
          : t < 60 ? ((b & c) | (b & d) | (c & d)) + 0x8f1bbcdc
            : (b ^ c ^ d) + 0xca62c1d6;
      const tmp = (((a << 5) | (a >>> 27)) + f + e + w[t]) >>> 0;
      e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = tmp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const ov = new DataView(out.buffer);
  [h0, h1, h2, h3, h4].forEach((h, i) => ov.setUint32(i * 4, h));
  return out;
}

/** uuid.uuid5(namespace, name) as text. @param {string} namespace @param {string} name */
export function uuid5(namespace, name) {
  const ns = namespace.replaceAll('-', '').match(/../g)?.map((x) => parseInt(x, 16)) ?? [];
  const nm = utf8(name);
  const msg = new Uint8Array(16 + nm.length);
  msg.set(ns);
  msg.set(nm, 16);
  const h = sha1(msg).slice(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const hex = [...h].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// -- ZIP (what zipfile.ZipFile writes for the EPUB): no dependencies, deflate by CompressionStream --

/** @typedef {{name: string, data: Uint8Array, deflate?: boolean, date?: Date}} ZipEntry */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 (zlib.crc32). @param {Uint8Array} data */
export function crc32(data) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Raw deflate, or null where CompressionStream('deflate-raw') is missing. @param {Uint8Array} data */
async function deflateRaw(data) {
  if (typeof CompressionStream === 'undefined') return null;
  let cs;
  try { cs = new CompressionStream('deflate-raw'); } catch { return null; }
  const stream = new Blob([data]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** MS-DOS time and date of D (local time, as zipfile writes them). @param {Date} d */
function dosTime(d) {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * A ZIP file of ENTRIES, in their order: deflated unless `deflate: false` (or no CompressionStream),
 * names in UTF-8. No ZIP64: under 4 GB.
 * @param {ZipEntry[]} entries
 */
export async function zip(entries) {
  /** @type {Uint8Array[]} */
  const parts = [];
  /** @type {Uint8Array[]} */
  const central = [];
  let offset = 0;
  const now = new Date();
  for (const e of entries) {
    const name = utf8(e.name);
    const ascii = name.length === e.name.length;
    const crc = crc32(e.data);
    const packed = e.deflate === false ? null : await deflateRaw(e.data);
    const method = packed ? 8 : 0;
    const body = packed ?? e.data;
    const { time, date } = dosTime(e.date ?? now);
    const flags = ascii ? 0 : 0x800;
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, e.data.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);
    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); // made by: MS-DOS, 2.0
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, e.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cd.set(name, 46);
    parts.push(local, body);
    central.push(cd);
    offset += local.length + body.length;
  }
  const cdSize = central.reduce((t, c) => t + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((t, p) => t + p.length, 0));
  let at = 0;
  for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}
