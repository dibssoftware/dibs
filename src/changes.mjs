// So a message or a question is on the person's screen as it's sent, not at the page's next look: the page
// asks what version of the talk it's looking at is current, and the answer waits until that changes.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { HOME } from './config.mjs';

const TALK = new Set(['messages.json', 'questions.json']);
// Under every limit on the way: 30 s on this Mac's side of the relay, 35 s on the page's.
const HOLD = 25e3;
// A page has one of these open. Past this many the rest are answered at once and look again as they always did.
const MOST = 40;

// Another process answering (a restart, the relay beside dibs web) counts from its own start.
const run = crypto.randomBytes(4).toString('hex');
let n = 0, watcher = null;
const waiting = new Set(), told = new Set();
const version = () => `${run}.${n}`;

function watch() {
  if (watcher) return;
  try {
    watcher = fs.watch(HOME, (ev, name) => {
      if (name && !TALK.has(name)) return;
      n++;
      for (const f of told) f();
      for (const f of [...waiting]) f();
    });
    watcher.unref();
    watcher.on('error', () => { watcher = null; });
  } catch { watcher = null; }
}
// f() on every change, before anyone waiting hears of it.
export const onChange = f => { told.add(f); };

// { v }, at once when v isn't the version now, else when it changes, or after HOLD with the same v.
export function changes(v, hold = HOLD) {
  watch();
  if (v !== version() || waiting.size >= MOST) return Promise.resolve({ v: version() });
  return new Promise(resolve => {
    const done = () => { waiting.delete(done); clearTimeout(timer); resolve({ v: version() }); };
    const timer = setTimeout(done, hold);
    waiting.add(done);
  });
}
