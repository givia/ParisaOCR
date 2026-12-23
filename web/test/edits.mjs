// A person's corrections must outlive changes of the page:  node web/test/edits.mjs
// test/edits/*.json: corrections as each version of the page wrote them, with the made-up pages they are for
// ({ data, pages: {pdf: { size, records }} }). A file is never changed; add one with every new field.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { applyPages, labelsFor, load } from '../js/ebook/corrections.js';
import * as review from '../js/ebook/review.js';

const dir = new URL('./edits/', import.meta.url);
const near = (/** @type {number[]} */ a, /** @type {number[]} */ b) => a.every((v, i) => Math.abs(v - b[i]) <= 2);
const box = (/** @type {number[]} */ b, /** @type {number} */ s) => b.map((v) => Math.round(v * s));
const rowsOf = (/** @type {any[]} */ records) => Object.fromEntries(records.map((r, k) => [k, { bbox: r.bbox, text: r.text }]));
const decided = (/** @type {number} */ n) => ({ type: 'text', lines: Object.fromEntries(Array.from({ length: n }, (_, k) => [k, { r: 'body' }])) });
/** What the person set, whatever row it is on: [the line's text, field, value]. @param {any} page */
const said = (page) => page.lines.flatMap((/** @type {any} */ it) => it.h.map((/** @type {string} */ k) => JSON.stringify([it.o, k, it[k]]))).sort();

for (const name of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
  const { data: raw, pages } = JSON.parse(readFileSync(new URL(name, dir), 'utf8'));
  const data = review.checked(review.clone(raw));
  assert.equal(review.newer(data), false);
  for (const [pdf, now] of Object.entries(pages)) {
    const was = data.pages[pdf], all = [...now.records, ...was.page.added ?? []];

    // read as before: nothing moves, and the converter gets every change
    assert.equal(review.fit(was, now.size, now.records), null, name);
    const given = labelsFor(load(raw), (n) => new Map(Object.entries(rowsOf([...pages[n].records, ...raw.pages[n].page.added ?? []])).map(([k, v]) => [Number(k), v])));
    assert.equal(given.get(Number(pdf)).get('lost'), 0);
    for (const it of was.lines) for (const k of it.h) assert.deepEqual(given.get(Number(pdf)).get('lines').get(it.i).get(k), it[k]);

    // read at another resolution, the first line lost and a new one between: every change on its own line still
    for (const s of [1, 2 / 3, 1.37]) {
      const records = now.records.map((/** @type {any} */ r) => ({ ...r, bbox: box(r.bbox, s) }));
      const row = { bbox: box([300, 505, 900, 560], s), text: 'خط تازه' };
      records.splice(1, 0, row);
      const size = now.size.map((/** @type {number} */ v) => Math.round(v * s));
      if (s === 1.37) was.size = now.size; // any size, if it is known
      const to = review.fit(was, size, records);
      if (s === 1.37) delete was.size;
      assert.ok(to, name);
      assert.deepEqual(said(to.page), said(was), `${name} at ${s}`);
      assert.equal(to.page.unfound, undefined);
      const rows = [...records, ...to.page.page.added ?? []];
      for (const it of to.page.lines) assert.equal(it.o, rows[it.i].text);
      for (const k of ['figures', 'untables', 'blocks']) (was.page[k] ?? []).forEach((/** @type {number[]} */ b, /** @type {number} */ i) => assert.ok(near(to.page.page[k][i], box(b, s)), k));
      if (was.page.crop) assert.ok(near(to.page.page.crop, box(was.page.crop, s)));
      if (was.page.added) assert.ok(near(to.page.page.added[0].words[0].bbox, box(was.page.added[0].words[0].bbox, s)));
      (was.page.captions ?? []).forEach((/** @type {number[]} */ c, /** @type {number} */ i) => assert.deepEqual(to.page.page.captions[i].map((/** @type {number} */ r) => rows[r].text), c.map((r) => all[r].text)));
      assert.equal(review.fit(to.page, size, records), null); // and there it stays

      // a changed line that is gone is not forgotten, not even by the next change
      const gone = to.page.lines.find((/** @type {any} */ it) => it.h.length && it.i < records.length);
      if (!gone) continue;
      const rest = records.filter((_, k) => k !== gone.i);
      const less = review.fit(to.page, size, rest);
      assert.deepEqual(less?.page.unfound.map((/** @type {any} */ it) => it.o), [gone.o]);
      const one = { ...review.empty(), pages: { [pdf]: less?.page } };
      review.editPage(one, Number(pdf), decided(rest.length), rowsOf([...rest, ...less?.page.page.added ?? []]), { lines: { 1: { r: 'quote' } } }, size);
      assert.equal(one.pages[pdf].unfound.length, 1);
      const again = review.fit(one.pages[pdf], size, records); // found when it is read again
      assert.equal(again?.page.unfound, undefined);
      assert.ok(again?.page.lines.some((/** @type {any} */ it) => it.o === gone.o && it.h.length));
    }
  }
  // the converter takes the pages' fields; every change can be taken back
  assert.equal(typeof applyPages, 'function');
  while (review.undo(data));
  assert.deepEqual(data.pages, {});
}

// what this version does not know stays
const records = [0, 1, 2].map((k) => ({ bbox: [100, 100 * k, 900, 100 * k + 60], text: `سطر ${k}` })), data = review.empty();
review.editPage(data, 1, decided(3), rowsOf(records), { lines: { 0: { r: 'quote' }, 1: { r: 'heading' } } }, [1000, 1000]);
Object.assign(data.pages[1], { later: 1 });
Object.assign(data.pages[1].page, { thing: 2 });
data.pages[1].h.push('thing');
Object.assign(data.pages[1].lines[1], { z: 3, tag: 4 });
data.pages[1].lines[1].h.push('z');
review.editPage(data, 1, decided(3), rowsOf(records), { lines: { 0: { r: 'body' } } }, [1000, 1000]);
const { later, page: { thing }, lines: [, { z, tag }] } = data.pages[1];
assert.deepEqual([later, thing, z, tag], [1, 2, 3, 4]);
assert.equal(review.newer({ version: review.VERSION + 1 }), true);
for (const bad of [null, [], 3, {}, { pages: [] }]) assert.throws(() => review.checked(bad));
assert.deepEqual(review.likeness(data, () => ['چیز دیگری']).same, 0);
console.log('edits: ok');
