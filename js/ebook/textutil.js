// Small text helpers: digits in three scripts, script detection, Persian number formatting
// (parisaocr/ebook/textutil.py).

import { WS, strip, sub } from './py.js';

/** Persian (U+06F0), Arabic-Indic (U+0660) and ASCII digits all occur in OCR output of Persian books. */
const DIGIT_MAP = new Map([
  ...Array.from({ length: 10 }, (_, i) => /** @type {[string, string]} */ ([String.fromCharCode(0x06f0 + i), String(i)])),
  ...Array.from({ length: 10 }, (_, i) => /** @type {[string, string]} */ ([String.fromCharCode(0x0660 + i), String(i)])),
]);
export const DIGITS = `0123456789${[...DIGIT_MAP.keys()].join('')}`;
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
export const LATIN = /[A-Za-z]/u;
export const ARABIC_SCRIPT = /[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff]/u;
export const SENTENCE_END = [...'.!?؟:»)]…"\'”'];

/** @param {string} s */
export const asciiDigits = (s) => [...s].map((c) => DIGIT_MAP.get(c) ?? c).join('');

/** The integer written in S (any digit script), or null if S is not only digits. @param {string} s */
export function toInt(s) {
  const t = asciiDigits(strip(s));
  return /^\d+$/.test(t) ? parseInt(t, 10) : null;
}

/** @param {number} n */
export const faNum = (n) => [...String(n)].map((c) => (c >= '0' && c <= '9' ? FA_DIGITS[Number(c)] : c)).join('');

/** Share of Latin letters among all letters (0 when there are none). @param {string} text */
export function latinRatio(text) {
  const lat = (text.match(/[A-Za-z]/gu) ?? []).length;
  const ara = (text.match(/[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff]/gu) ?? []).length;
  return lat + ara ? lat / (lat + ara) : 0;
}

/** @param {string} s */
export function isDigits(s) {
  const t = strip(s);
  return t.length > 0 && [...t].every((c) => DIGITS.includes(c));
}

const PERCENT = new RegExp(`(?<=[${FA_DIGITS}])/(?=[${WS}.،؛:)]|$)`, 'gu');
const TIGHT = /(?<=[\u0600-\u06ff])([:،؛])(?=[\u0600-\u06ff])/gu;

/**
 * OCR slips that are safe to undo everywhere: the percent sign read as a slash ("۹۰/ مابقی"), and a
 * missing space after a colon or comma between Persian words ("مقدمه:طرح").
 * @param {string} text
 */
export const normalize = (text) => sub(TIGHT, '\\1 ', text.replace(PERCENT, '٪'));
