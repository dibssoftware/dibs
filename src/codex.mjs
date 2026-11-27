// What a Codex agent says about its own work, read from Codex's session files
// (~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl), the same way src/about.mjs
// reads Claude Code's: only the file's tail, kept until it grows. A Codex agent is found by
// the thread id Codex puts in its commands' environment (CODEX_THREAD_ID), which dibs keeps on
// its posts and runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planItems, runIds } from './about.mjs';
import { outcomeOf, firstSentence } from './outcome.mjs';

const SESSIONS = process.env.DIBS_CODEX_SESSIONS || path.join(os.homedir(), '.codex', 'sessions');
// The newest file's tail holds the plan and the last turns; its head the folder and first prompt.
const TAIL = 256 * 1024;
const HEAD = 32 * 1024;
// A thread is looked for among this many of the newest days' folders: older ones aren't at work.
const DAYS_LOOKED = 14;
const RUNS_KEPT = 20;
const PROMPT_SHOWN = 600;

const kept = new Map();
let days = null, daysAt = 0;

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 3).trimEnd()}...` : s);
const subdirs = d => { try { return fs.readdirSync(d).filter(x => /^\d+$/.test(x)).sort().reverse(); } catch { return []; } };

function fileOf(thread) {
  if (!/^[\w-]{8,64}$/.test(thread || '')) return null;
  const hit = kept.get(`path:${thread}`);
  if (hit && fs.existsSync(hit)) return hit;
  if (!days || Date.now() - daysAt > 30e3) {
    days = [];
    for (const y of subdirs(SESSIONS)) for (const m of subdirs(path.join(SESSIONS, y))) for (const d of subdirs(path.join(SESSIONS, y, m))) {
      if (days.length >= DAYS_LOOKED) break;
      days.push(path.join(SESSIONS, y, m, d));
    }
    daysAt = Date.now();
  }
  for (const d of days) {
    let names = [];
    try { names = fs.readdirSync(d); } catch {}
    const f = names.find(n => n.endsWith(`-${thread}.jsonl`));
    if (f) { kept.set(`path:${thread}`, path.join(d, f)); return path.join(d, f); }
  }
  return null;
}

function slice(file, from, length) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    return buf.subarray(0, fs.readSync(fd, buf, 0, length, from)).toString('utf8');
  } finally { fs.closeSync(fd); }
}
function parse(text, dropFirst, dropLast) {
  const parts = text.split('\n');
  if (dropFirst) parts.shift();
  if (dropLast) parts.pop();
  const out = [];
  for (const l of parts) { if (!l) continue; try { out.push(JSON.parse(l)); } catch {} }
  return out;
}
const json = s => { if (s && typeof s === 'object') return s; try { return JSON.parse(s); } catch { return null; } };
const outputOf = o => (typeof o === 'string' ? (json(o)?.output ?? o) : Array.isArray(o) ? o.map(x => x?.text || '').join('\n') : '');

function head(entries) {
  const out = {};
  for (const e of entries) {
    const p = e.payload || {};
    if (e.type === 'session_meta') { out.cwd = p.cwd || out.cwd; if (p.git?.branch) out.branch = p.git.branch; }
    if (!out.asked && e.type === 'event_msg' && p.type === 'user_message' && typeof p.message === 'string' && p.message.trim()) out.asked = cut(p.message.trim(), PROMPT_SHOWN);
  }
  return out;
}

function tail(entries) {
  const out = { runs: [] };
  const calls = new Map();
  let order = 0, after = null;
  for (const e of entries) {
    const at = Date.parse(e.timestamp) || null;
    const p = e.payload || {};
    if (e.type === 'turn_context' && p.model) out.model = p.model;
    if (e.type === 'event_msg' && p.type === 'thread_settings_applied' && p.thread_settings?.model) out.model = p.thread_settings.model;
    if (e.type === 'event_msg' && p.type === 'user_message') out.prompt = at;
    if (e.type === 'event_msg' && p.type === 'agent_message' && p.message?.trim()) {
      out.said = { text: p.message.trim(), at, order: ++order };
      if (after && after.reading === undefined) after.reading = firstSentence(p.message);
    }
    if (e.type === 'event_msg' && p.type === 'task_complete' && p.last_agent_message) out.complete = { text: String(p.last_agent_message), at };
    if (e.type === 'response_item' && (p.type === 'function_call' || p.type === 'custom_tool_call')) {
      out.tool = { at, order: ++order };
      const args = json(p.arguments ?? p.input) || {};
      const cmd = Array.isArray(args.command) ? args.command.join(' ') : String(args.cmd || args.command || p.input || '');
      calls.set(p.call_id, { at, dibs: /(^|[\s;&|("])dibs\s+(run|hold)\b/.test(cmd) });
      if (p.name === 'update_plan') out.plan = { from: 'codex', at, items: planItems(args.plan, x => x.step) };
      if (after) after = null;
    }
    const done = e.type === 'event_msg' && p.type === 'exec_command_end' ? { id: p.call_id, text: p.aggregated_output ?? [p.stdout, p.stderr].filter(Boolean).join('\n'), code: p.exit_code }
      : e.type === 'response_item' && (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') ? { id: p.call_id, text: outputOf(p.output) } : null;
    if (done && calls.has(done.id)) {
      const call = calls.get(done.id);
      calls.delete(done.id);
      const ids = runIds(done.text || '');
      if (!ids.length && !call.dibs) continue;
      after = { at: call.at, doneAt: at, ids, outcome: outcomeOf(done.text || '', done.code ?? null) };
      out.runs.push(after);
    }
  }
  if (out.plan && !out.plan.items.length) delete out.plan;
  out.runs = out.runs.slice(-RUNS_KEPT);
  return out;
}

// { project, branch, model, asked, ...work } for one Codex thread, or null.
export function codexWork(thread) {
  const file = fileOf(thread);
  if (!file) return null;
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const hit = kept.get(file);
  if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.v;
  let v = null;
  try {
    const from = Math.max(0, st.size - TAIL);
    const h = hit?.h || head(parse(slice(file, 0, Math.min(HEAD, st.size)), false, st.size > HEAD));
    v = { ...h, project: h.cwd ? path.basename(h.cwd) : null, ...tail(parse(slice(file, from, st.size - from), from > 0, false)) };
    delete v.cwd;
    kept.set(file, { size: st.size, mtime: st.mtimeMs, v, h });
  } catch { v = null; }
  return v;
}
