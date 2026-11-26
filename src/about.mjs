// What an agent is and what it's doing, for the person's screens: read from Claude Code's own
// transcripts, never from anything the agent has to post. A session's title (Claude Code names
// each one), its project and branch, its model, what it was asked, and the tool it called last;
// a subagent's brief (the description its lead gave it) and its kind.
//
// Transcripts are megabytes, so only their last TAIL bytes are read, and each file's reading is
// kept until it grows. Nothing here runs in the hook: only threadsJson (the page, the apps,
// dibs threads --json) asks.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROJECTS = process.env.DIBS_CLAUDE_PROJECTS || path.join(os.homedir(), '.claude', 'projects');
// The last 256 KB holds the newest title, tool call and model in all but the longest tool outputs.
const TAIL = 256 * 1024;
// What it was asked is the transcript's first prompt; one longer than this is cut.
const HEAD = 64 * 1024;
// The brief as it reaches a phone screen: the first lines of it.
const PROMPT_SHOWN = 600;

const kept = new Map();
let dirs = null, dirsAt = 0;

// Claude Code keeps a session's transcript under a folder named for its project; find it by name.
function transcriptOf(session) {
  if (!/^[\w-]{1,128}$/.test(session || '')) return null;
  const hit = kept.get(`path:${session}`);
  if (hit && fs.existsSync(hit)) return hit;
  if (!dirs || Date.now() - dirsAt > 30e3) {
    try { dirs = fs.readdirSync(PROJECTS); } catch { dirs = []; }
    dirsAt = Date.now();
  }
  for (const d of dirs) {
    const f = path.join(PROJECTS, d, `${session}.jsonl`);
    if (fs.existsSync(f)) { kept.set(`path:${session}`, f); return f; }
  }
  return null;
}

function slice(file, from, length) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, from);
    return buf.subarray(0, n).toString('utf8');
  } finally { fs.closeSync(fd); }
}

function lines(text, { dropFirst = false, dropLast = false } = {}) {
  const parts = text.split('\n');
  if (dropFirst) parts.shift();
  if (dropLast) parts.pop();
  const out = [];
  for (const l of parts) { if (!l) continue; try { out.push(JSON.parse(l)); } catch {} }
  return out;
}

// "claude-opus-5-5" -> "Opus 5.5". Other models keep their own names.
export function modelName(id) {
  const m = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id || '');
  if (!m) return id || null;
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

const base = p => (typeof p === 'string' && p ? path.basename(p) : null);
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 3).trimEnd()}...` : s);

// The tool it called last, in the words a person reads. A Bash call says only its description:
// a command line can carry a token.
export function doing(name, input = {}) {
  const i = input || {};
  switch (name) {
    case 'Bash': return i.description ? cut(String(i.description), 90) : 'Running a command';
    case 'Edit': case 'MultiEdit': return `Editing ${base(i.file_path) || 'a file'}`;
    case 'Write': return `Writing ${base(i.file_path) || 'a file'}`;
    case 'Read': return `Reading ${base(i.file_path) || 'a file'}`;
    case 'NotebookEdit': return `Editing ${base(i.notebook_path) || 'a notebook'}`;
    case 'Grep': case 'Glob': return 'Searching the code';
    case 'Agent': case 'Task': return i.description ? `Started a subagent: ${cut(String(i.description), 70)}` : 'Started a subagent';
    case 'WebSearch': return 'Searching the web';
    case 'WebFetch': { try { return `Reading ${new URL(i.url).hostname}`; } catch { return 'Reading a web page'; } }
    case 'AskUserQuestion': return 'Asking you a question';
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return 'Updating its to-do list';
    case 'Skill': return i.skill ? `Using the ${i.skill} skill` : 'Using a skill';
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name || '');
  if (mcp) return `Using ${mcp[1].replace(/^plugin_|^claude_ai_/, '').replace(/[_-]+/g, ' ')}: ${mcp[2].replace(/[_-]+/g, ' ')}`;
  return name ? `Using ${name}` : null;
}

// The first thing the person (or its lead) asked, without the reminders Claude Code wraps around it.
function firstPrompt(entries) {
  for (const e of entries) {
    if (e.type !== 'user' || e.isMeta || e.message?.role !== 'user') continue;
    const c = e.message.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter(x => x?.type === 'text').map(x => x.text).join('\n') : '';
    const plain = text.replace(/<([\w-]+)>[\s\S]*?<\/\1>/g, '').trim();
    if (plain && !plain.startsWith('<') && !plain.startsWith('Caveat:')) return cut(plain, PROMPT_SHOWN);
  }
  return null;
}

// Newest first: the newest title, branch, folder, model and tool call in the tail.
function fromTail(entries) {
  const out = {};
  let seen = false;
  for (let k = entries.length - 1; k >= 0; k--) {
    const e = entries[k];
    if (!out.title && e.type === 'ai-title' && e.aiTitle) out.title = String(e.aiTitle);
    if (!out.title && e.type === 'custom-title' && e.customTitle) out.title = String(e.customTitle);
    if (out.branch === undefined && typeof e.gitBranch === 'string') out.branch = e.gitBranch && e.gitBranch !== 'HEAD' ? e.gitBranch : null;
    if (!out.cwd && typeof e.cwd === 'string') out.cwd = e.cwd;
    if (e.type === 'assistant' && e.message) {
      if (!out.model && e.message.model && e.message.model !== '<synthetic>') out.model = e.message.model;
      // Only its newest turn says what it's doing: a reply after the tool call means it's done with it.
      if (!seen) {
        seen = true;
        const use = (Array.isArray(e.message.content) ? e.message.content : []).filter(x => x?.type === 'tool_use').at(-1);
        if (use) out.now = { text: doing(use.name, use.input), at: Date.parse(e.timestamp) || null };
      }
    }
  }
  return out;
}

// One transcript, read once per change of its size.
function read(file, { head = false } = {}) {
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const hit = kept.get(file);
  if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.v;
  let v = {};
  try {
    const from = Math.max(0, st.size - TAIL);
    v = fromTail(lines(slice(file, from, st.size - from), { dropFirst: from > 0 }));
    const first = hit?.v?.asked !== undefined ? hit.v.asked : firstPrompt(lines(slice(file, 0, Math.min(HEAD, st.size)), { dropLast: st.size > HEAD }));
    if (head || first) v.asked = first;
  } catch { v = {}; }
  kept.set(file, { size: st.size, mtime: st.mtimeMs, v });
  return v;
}

// { title, project, branch, model, started, asked, now, kind, brief, finished } as far as known.
// session: Claude Code's session id; agentId: "main" or a subagent's id.
export function about(session, agentId, { started = null } = {}) {
  const file = transcriptOf(session);
  if (!file) return null;
  const main = read(file) || {};
  const project = base(main.cwd);
  if (!agentId || agentId === 'main') {
    return clean({ title: main.title, project, branch: main.branch, model: modelName(main.model), started, asked: main.asked, now: main.now });
  }
  if (!/^[\w-]{1,128}$/.test(agentId)) return null;
  const dir = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, `agent-${agentId}.meta.json`), 'utf8')); } catch {}
  const sub = read(path.join(dir, `agent-${agentId}.jsonl`), { head: true }) || {};
  return clean({
    kind: meta.agentType || null, brief: meta.description || null, finished: meta.finished === true || undefined,
    model: modelName(sub.model || meta.model), project: base(sub.cwd) || project, branch: sub.branch ?? main.branch,
    asked: sub.asked, now: sub.now, lead: main.title,
  });
}

// The files an agent changed and read, for dibs who knows (src/route.mjs): the tool calls in its
// transcript and its subagents'. More of the transcript than about() reads, since an edit from an
// hour ago still says who knows a file; only dibs who knows asks, never the hook.
const TOUCH_TAIL = 2 * 1024 * 1024;
const WRITES = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

// { path, at, how: 'edited' | 'read' } for each file, its newest call of each kind, and the folder it works in.
function touchedIn(file) {
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const hit = kept.get(`touch:${file}`);
  if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.v;
  const v = { cwd: null, files: [] };
  try {
    const from = Math.max(0, st.size - TOUCH_TAIL);
    const newest = new Map();
    for (const e of lines(slice(file, from, st.size - from), { dropFirst: from > 0 })) {
      if (typeof e.cwd === 'string') v.cwd = e.cwd;
      if (e.type !== 'assistant' || !Array.isArray(e.message?.content)) continue;
      const at = Date.parse(e.timestamp);
      if (!at) continue;
      for (const use of e.message.content) {
        if (use?.type !== 'tool_use' || (!WRITES.has(use.name) && use.name !== 'Read')) continue;
        const p = use.input?.file_path ?? use.input?.notebook_path;
        if (typeof p !== 'string' || !p) continue;
        const how = WRITES.has(use.name) ? 'edited' : 'read';
        const abs = path.resolve(typeof e.cwd === 'string' ? e.cwd : '/', p);
        newest.set(`${how}\0${abs}`, { path: abs, at, how });
      }
    }
    v.files = [...newest.values()];
  } catch {}
  kept.set(`touch:${file}`, { size: st.size, mtime: st.mtimeMs, v });
  return v;
}

// What a session's agents touched since then: { cwd, files: [{ path, at, how, agentId? }] }, or
// null with no transcript. A subagent's calls carry its id.
export function touched(session, since) {
  const file = transcriptOf(session);
  if (!file) return null;
  const main = touchedIn(file) || { cwd: null, files: [] };
  const out = { cwd: main.cwd, files: main.files.filter(x => x.at >= since) };
  const dir = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
  let names = [];
  try { names = fs.readdirSync(dir).filter(n => /^agent-[\w-]+\.jsonl$/.test(n)); } catch {}
  for (const n of names) {
    const f = path.join(dir, n);
    try { if (fs.statSync(f).mtimeMs < since) continue; } catch { continue; }
    const agentId = n.slice('agent-'.length, -'.jsonl'.length);
    for (const x of touchedIn(f)?.files || []) if (x.at >= since) out.files.push({ ...x, agentId });
  }
  return out;
}

function clean(o) {
  for (const k of Object.keys(o)) if (o[k] == null || o[k] === '') delete o[k];
  return Object.keys(o).length ? o : null;
}
