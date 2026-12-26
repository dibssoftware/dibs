// Whether Claude Code can be woken with a message (src/ears.mjs). On its own because the guard hook
// loads it as a turn ends or a session starts, and loads as little as it can.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIBS_HOME = process.env.DIBS_HOME || path.join(os.homedir(), '.dibs');
const SESSIONS = process.env.DIBS_SESSIONS || path.join(os.homedir(), '.claude', 'sessions');
const SETTINGS = process.env.DIBS_CLAUDE_SETTINGS || path.join(os.homedir(), '.claude', 'settings.json');
// The first Claude Code whose asyncRewake dibs trusts: before it, a hook that failed at once could wake
// its agent forever, and a version that doesn't know the field would wait on the hook itself.
const SINCE = [2, 1, 348];
const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const up = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
export function atLeast(v, min = SINCE) {
  const p = String(v || '').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((p[i] || 0) !== min[i]) return (p[i] || 0) > min[i];
  return true;
}

// The running Claude Code a session is in: { pid, ok }, ok when this version can be woken. Null when none is.
export function claudeOf(session) {
  let names = [];
  try { names = fs.readdirSync(SESSIONS).filter(n => /^\d+\.json$/.test(n)); } catch {}
  for (const n of names) {
    const x = read(path.join(SESSIONS, n));
    if (x?.sessionId === session && Number.isInteger(x.pid) && up(x.pid)) return { pid: x.pid, ok: atLeast(x.version), status: x.status };
  }
  return null;
}

// The same as a session starts, before its own file is there: by the process or the program the hook's environment names.
function starting(env) {
  const x = Number(env.CLAUDE_PID) ? read(path.join(SESSIONS, `${Number(env.CLAUDE_PID)}.json`)) : null;
  const v = x?.version || /versions?\/(\d+\.\d+\.\d+)/.exec(env.CLAUDE_CODE_EXECPATH || '')?.[1];
  return v ? { ok: atLeast(v) } : null;
}

// bin/dibs-ear waits in curl, which a small Linux may not have.
const curl = env => String(env.PATH || '').split(path.delimiter).some(d => d && fs.existsSync(path.join(d, 'curl')));

// Whether messages wake this session by themselves: the ear is among its hooks (dibs's settings entry,
// or the plugin's), the helper that answers it is up, and this Claude Code can be woken.
export function pushes(session, env = process.env, file = SETTINGS) {
  if (process.platform === 'win32' || typeof session !== 'string' || !session || /^sdk-/.test(env.CLAUDE_CODE_ENTRYPOINT || '')) return false;
  if (!fs.existsSync(path.join(DIBS_HOME, 'guard.sock')) || !curl(env)) return false;
  try { return (!!env.CLAUDE_PLUGIN_ROOT || /dibs-ear/.test(fs.readFileSync(file, 'utf8'))) && (claudeOf(session) || starting(env))?.ok === true; } catch { return false; }
}
