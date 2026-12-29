// Persian text normalization: a port of canonical() in parisaocr/fa_text.py (the orthography the
// model emits; Arabic yeh/kaf, Arabic-Indic digits, presentation forms, bidi controls and tatweel are
// fixed, ZWNJ, Persian digits, diacritics and Persian punctuation are kept).

export const ZWNJ = '\u200c';
const BIDI_CONTROLS = '\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\ufeff';
const ARABIC_INDIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/** @type {Map<string, string>} */
const CANON = new Map([
  ['ي', 'ی'], ['ى', 'ی'], ['ك', 'ک'], ['ە', 'ه'],
  ['\u0640', ''], // a tatweel inside a word (kashida) is typographic stretching
  ['\u2026', '...'],
  ...Array.from('\u2010\u2011\u2012\u2013\u2014\u2015\u2212', (d) => /** @type {[string, string]} */ ([d, '-'])),
  ...Array.from(ARABIC_INDIC_DIGITS, (a, i) => /** @type {[string, string]} */ ([a, PERSIAN_DIGITS[i]])),
  ...Array.from(BIDI_CONTROLS, (c) => /** @type {[string, string]} */ ([c, ''])),
]);

const PRESENTATION_FORMS = /[\ufb50-\ufdff\ufe70-\ufeff]/gu;
// A tatweel not attached to a preceding Arabic-script letter (or its vowel mark) is a dash.
const DASH_TATWEEL = /(?<![\u0620-\u065f\u066e-\u06d3\u06d5\u06fa-\u06ff])\u0640+/gu;
const SPACES = /[^\S\n]+/gu;
const ZWNJ_RUNS = /\u200c+/gu;
const HEH_HAMZA = /ه\u200c?\u0654/gu;
const LOOSE_ZWNJ = /\u200c(?=\s|$)|(?<=\s)\u200c|^\u200c/gmu;

/** @param {string} text */
function translate(text) {
  let out = '';
  for (const ch of text) out += CANON.get(ch) ?? ch;
  return out;
}

/** @param {string} text */
export function canonical(text) {
  text = text.replace(PRESENTATION_FORMS, (m) => m.normalize('NFKC'));
  text = translate(text.normalize('NFC').replace(DASH_TATWEEL, '-'));
  text = text.replace(HEH_HAMZA, 'ۀ');
  text = text.replace(ZWNJ_RUNS, ZWNJ);
  text = text.replace(LOOSE_ZWNJ, '');
  return text.split('\n').map((line) => line.replace(SPACES, ' ').trim()).filter((line) => line).join('\n');
}
