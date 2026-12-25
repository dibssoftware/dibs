// Which agent started which. A T3 Code thread that an agent opens for another names its own
// thread in the first prompt ('[T3 Code: the agent in T3 thread "<id>" ... sent this message, not
// the user.]'), and every session T3 runs has its own thread's id in its environment. The guard
// hook notes that id once per session, so the person's page can put each helper under the agent
// that started it (src/brief.mjs). Subagents need none of this: they share their lead's session.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIBS_HOME = process.env.DIBS_HOME || path.join(os.homedir(), '.dibs');
const FILE = path.join(DIBS_HOME, 't3threads.json');
const KEEP = 500;
const ID = /^[0-9a-f-]{8,64}$/i;
const BY = /^\[T3 Code: the agent in T3 thread "([0-9a-f-]{8,64})"[^\]]*\]\s*/i;

function read() {
  try { const x = JSON.parse(fs.readFileSync(FILE, 'utf8')); return x && typeof x === 'object' && !Array.isArray(x) ? x : {}; } catch { return {}; }
}

// From the hook, with the agent's environment: cheap when there's nothing new, and never throws.
export function noteThread(session, id = process.env.T3CODE_THREAD_ID) {
  if (!ID.test(id || '') || typeof session !== 'string' || !/^[\w-]{1,128}$/.test(session)) return;
  const all = read();
  if (all[session] === id) return;
  delete all[session];
  all[session] = id;
  try {
    fs.mkdirSync(DIBS_HOME, { recursive: true });
    // The resident guard's workers share a pid, and two new sessions can come at once.
    const tmp = `${FILE}.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-KEEP))), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
  } catch {}
}

// Session id -> T3 thread id, for the sessions noted so far.
export const threadIds = () => new Map(Object.entries(read()));

// The T3 thread whose agent sent this first prompt, or null when the person did.
export const startedBy = asked => BY.exec(String(asked || ''))?.[1] || null;
// The prompt without T3's own line about who sent it.
export const plainAsk = asked => (asked ? String(asked).replace(BY, '') : asked);
