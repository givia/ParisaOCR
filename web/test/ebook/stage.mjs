// Run one stage of the JavaScript EPUB converter on the dumped books and compare it with the Python
// converter's result for the same input (web/tools/ebook_dump.py; dumps in WEBPORT, by default
// /home/givia/Workspace/tesseract/work/webport/BOOK/).
//
//     node web/test/ebook/stage.mjs STAGE [BOOK...] [--max N]
//
// STAGE is a module in stages/: it exports `run(dir)`, the stage's result for the book in DIR (read
// from the previous stage's dump), and `expected`, the dump to compare it with (e.g. '2-layouts');
// or `check(dir)` that does its own comparison and returns { count, diffs }.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { serialize } from '../../js/ebook/graph.js';
import { compare } from './compare.mjs';
import { RULES } from '../../js/ebook/rules.js';

// Python has none of these; RULES=1 keeps them on, RULES=order,quotes only those, to see what they change
const on = process.env.RULES ?? '';
if (on !== '1') for (const k of Object.keys(RULES)) /** @type {any} */ (RULES)[k] = on.split(',').includes(k);

const args = process.argv.slice(2);
const maxAt = args.indexOf('--max');
const max = maxAt >= 0 ? Number(args.splice(maxAt, 2)[1]) : 8;
const [stage, ...books] = args;
const root = process.env.WEBPORT ?? '/home/givia/Workspace/tesseract/work/webport';
const mod = await import(`./stages/${stage}.mjs`);
const all = books.length ? books : readdirSync(root).filter((b) => existsSync(`${root}/${b}/5-book.json`)).sort();
let failed = 0;
for (const book of all) {
  const dir = `${root}/${book}`;
  const t = performance.now();
  let r;
  try {
    if (mod.check) r = await mod.check(dir, { max });
    else {
      const got = serialize(await mod.run(dir));
      if (process.env.KEEP) writeFileSync(`${dir}/js-${mod.expected}.json`, JSON.stringify(got));
      r = compare(JSON.parse(readFileSync(`${dir}/${mod.expected}.json`, 'utf8')), got, { max });
    }
  } catch (e) {
    r = { count: 1, diffs: [`error: ${e instanceof Error ? e.stack : e}`] };
  }
  const ms = performance.now() - t;
  if (r.count) failed++;
  console.log(`${book.padEnd(14)} ${r.count ? `${r.count} differences` : 'the same'} (${(ms / 1000).toFixed(1)} s)`);
  for (const d of r.diffs) console.log(`    ${d}`);
}
console.log(`${all.length - failed} of ${all.length} books the same`);
process.exit(failed ? 1 : 0);
