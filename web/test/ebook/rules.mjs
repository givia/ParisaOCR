// The browser converter's own rules (js/ebook/rules.js), on made-up pages:  node web/test/ebook/rules.mjs
import assert from 'node:assert/strict';
import { drawings, gridBox, innerRules, underline, withoutEdge } from '../../js/ebook/rules.js';

const line = (y, text = 'متن', h = 40, x0 = 100, x1 = 900) => ({ bbox: [x0, y, x1, y + h], text });
const body = [100, 180, 260, 340, 420].map((y) => line(y));

// a rule with the text going on below it is an underline; a gap, small type or a number below it make it the separator
assert.equal(underline(385, body), true);
assert.equal(underline(470, [...body, line(560)]), false);
assert.equal(underline(470, [...body, line(500, 'متن', 30)]), false);
assert.equal(underline(470, [...body, line(500, '۱- متن')]), false);
assert.equal(underline(470, [...body, line(500, '* متن')]), false);
assert.equal(underline(145, body), false); // too little text above to know the pitch

// two verticals joined by a horizontal are a grid; the edge of the scan and the paper is no rule
const vr = [[200, 300, 600, 4], [700, 300, 600, 4]];
assert.deepEqual(gridBox(vr, [[300, 198, 702, 4]], 1000), [198, 300, 702, 600]);
assert.equal(gridBox(vr, [[300, 198, 400, 4]], 1000), null);
assert.equal(gridBox([[200, 300, 600, 4], [210, 300, 600, 4]], [[300, 198, 702, 4]], 1000), null);
assert.deepEqual(withoutEdge([[2, 0, 1000, 2], ...vr], 1000), vr);
assert.deepEqual(innerRules([[960, 0, 1000, 2], ...vr], body, 1000), vr);

// a drawing: its strokes, the rule in it and the label beside it, but not the text above
const w = 125, h = 125, data = new Uint8Array(w * h);
for (let y = 75; y < 100; y++) for (let x = 40; x < 60; x++) data[y * w + x] = 1;
const label = line(700, 'برچسب', 40, 520, 700);
const [box, ...more] = drawings({ h, w, data }, [[330, 610, 790, 4]], null, [...body, label], 1000, 1000);
assert.equal(more.length, 0);
assert.ok(box[0] <= 330 && box[2] >= 700 && box[1] >= 460 && box[3] >= 790, String(box));
console.log('rules: ok');

// a raised mark the line reader missed: a person's text stays, and Latin words keep their order
import { MARK, insert } from '../../js/ebook/markers.js';
const mixed = (extra = {}) => {
  const words = [['بنام', 800], ['Post', 500], ['Lethargica', 600], ['نامیده', 400], ['شد', 300]].map(([text, x]) => ({ text, bbox: [x, 0, x + 80, 40] }));
  return { text: words.map((x) => x.text).join(' '), words, bbox: [300, 0, 880, 40], ...extra };
};
let l = mixed();
insert(l, 420, MARK);
assert.equal(l.text, `بنام Post Lethargica نامیده${MARK} شد`);
l = mixed({ text: 'به‌نام Post Lethargica نامیده میشد', forced_fields: new Set(['x']) });
insert(l, 420, MARK);
assert.equal(l.text, `به‌نام Post Lethargica نامیده${MARK} میشد`);
l = mixed({ text: 'به‌نام Post Lethargica* نامیده میشد', forced_fields: new Set(['x']) }); // they typed the marker
insert(l, 420, MARK);
assert.equal(l.text, 'به‌نام Post Lethargica* نامیده میشد');
l = mixed({ text: 'یک متن دیگر', forced_fields: new Set(['x']) }); // no telling where: as typed
insert(l, 420, MARK);
assert.equal(l.text, 'یک متن دیگر');
console.log('markers: ok');
