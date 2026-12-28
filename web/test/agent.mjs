// The assistant's commands (js/agent.js) are public: prompts people saved name them. Each one in the help exists, each
// one that exists is in the help, and none that was ever published is gone.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const code = readFileSync(new URL('../js/agent.js', import.meta.url), 'utf8');
const help = /const HELP = `([\s\S]*?)`;\n/.exec(code)?.[1] ?? '';
const listed = new Set([...help.slice(help.indexOf('\nLOOK')).matchAll(/^([a-z]\w*)\(/gim)].map((m) => m[1]));
const body = code.slice(code.indexOf('\nconst api = {'), code.indexOf('\nconst PROMPT'));
const made = new Set([...body.matchAll(/^ {2}(?:async )?([a-z]\w*)(?:\(|:|,$)/gim)].map((m) => m[1]));
made.delete('help');
assert.deepEqual([...listed].sort(), [...made].sort());

const PUBLISHED = ['status', 'wait', 'issues', 'read', 'page', 'look', 'show', 'toc', 'preview', 'changes', 'setText', 'setTexts', 'setRole', 'setPara', 'linkNote', 'unlink', 'notesFrom',
  'readBox', 'order', 'addPicture', 'setPicture', 'setCaption', 'notTable', 'setPage', 'setBook', 'skip', 'undo', 'epub'];
for (const name of PUBLISHED) assert.ok(made.has(name), `${name} is gone`);
console.log(`${made.size} commands ok`);
