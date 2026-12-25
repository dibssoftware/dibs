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
import { outcomeOf, firstSentence } from './outcome.mjs';
import { startedBy } from './starter.mjs';

const fwd = p => (process.platform === 'win32' ? p.replace(/\\/g, '/') : p);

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

function bytes(file, from, length) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, from);
    return buf.subarray(0, n);
  } finally { fs.closeSync(fd); }
}
const slice = (...a) => bytes(...a).toString('utf8');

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

// A plan item's status in three words: done, doing, todo. Deleted ones are dropped (null).
const STATUS = { completed: 'done', done: 'done', in_progress: 'doing', doing: 'doing', pending: 'todo', todo: 'todo' };
const status = s => (s === 'deleted' ? null : STATUS[s] || 'todo');
export function planItems(list, textOf) {
  return (Array.isArray(list) ? list : []).map(x => {
    const st = status(x?.status);
    const text = String(textOf(x) || '').trim();
    if (!st || !text) return null;
    return { text: cut(text, PLAN_ITEM_SHOWN), status: st, ...(st === 'doing' && x.activeForm && { active: cut(String(x.activeForm), PLAN_ITEM_SHOWN) }) };
  }).filter(Boolean).slice(0, PLAN_ITEMS);
}
const PLAN_ITEMS = 30, PLAN_ITEM_SHOWN = 120;
// Runs kept per transcript, newest: a day's worth for any agent that waits its turn.
const RUNS_KEPT = 20;
// A tool result's text, whatever shape Claude Code stored it in.
const resultText = c => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => (typeof x === 'string' ? x : x?.type === 'text' ? x.text : '')).join('\n') : '');
// The ids on dibs run's last line: "dibs: tests passed in 2m 4s (waited 3s). #26565", or before 0.0.191 "dibs: #26565 test, waited ...".
export const runIds = text => [...new Set([...String(text).matchAll(/^dibs: (?:#(\d+) \S+, waited |.*\. #(\d+)\s*$)/gm)].map(m => Number(m[1] || m[2])))];
const textOf = c => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter(x => x?.type === 'text').map(x => x.text).join('\n') : '');

// An agent's message to the person as lines of plain sentences: no code, quotes, tables, headings or
// markdown marks, and no address standing on its own.
const plainLines = text => String(text || '').replace(/```[\s\S]*?```/g, '\n').split('\n').map(x => x.trim())
  .filter(l => l && !/^(>|\||#|-{3,}$|!\[)/.test(l))
  .map(l => ({ bold: /^\*\*[^*]+\*\*:?$/.test(l), text: l.replace(/^(?:[-*+]|\d+[.)])\s+/, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<?https?:\/\/\S+>?/g, '').replace(/[*`]+/g, '').replace(/\s+/g, ' ').trim() }))
  .filter(l => l.text);
const sentences = x => x.split(/(?<=[.!?])\s+(?=["'(]?[A-Z0-9])/).map(y => y.trim()).filter(Boolean);
const clip = (x, n) => (x.length > n ? `${x.slice(0, n - 1).replace(/\s+\S*$/, '')}…` : x);

// What it says, short enough to read at a glance: its first sentence, and the next one when the first is brief.
const UPDATE = 200, BRIEF = 90;
export function updateOf(text) {
  const first = plainLines(text)[0];
  if (!first) return null;
  const all = sentences(first.text);
  const two = all[1] && all[0].length < BRIEF && all[0].length + all[1].length < UPDATE ? `${all[0]} ${all[1]}` : all[0];
  return clip(two, UPDATE);
}

// The questions an agent ends its turn on, for someone reading ten threads at once: the first few
// in full, each with what it says right after ("I'd say yes."), and how many there are. A heading
// ("What went wrong?") isn't asking.
const ASK_SHOWN = 240, ASKS = 5, THEN = 180;
export function askOf(text) {
  const out = [];
  for (const l of plainLines(text)) {
    if (l.bold && !/^(can|should|do|does|did|is|are|may|shall|want|would|will|which|who|when|where|what should|what do|how should|ok|okay)\b/i.test(l.text)) continue;
    const all = sentences(l.text);
    all.forEach((x, i) => {
      if (!x.endsWith('?')) return;
      // "The first matters most: can I release it?" asks what follows the colon.
      const q = /^[^?]*:\s+(.{12,})$/.exec(x)?.[1] || x;
      if (q.length < 8 || q.length > ASK_SHOWN) return;
      const rest = all.slice(i + 1), next = rest.findIndex(y => y.endsWith('?'));
      const then = clip((next < 0 ? rest : rest.slice(0, next)).join(' '), THEN);
      out.push({ text: q[0].toUpperCase() + q.slice(1), ...(then && { then }) });
    });
  }
  return out.length ? { all: out.slice(0, ASKS), n: out.length } : null;
}

// A prompt the person wrote. Not another agent's message through T3, a finished background task, or
// the summary a session goes on from: none of those answers what the agent asked them.
const FROM_AGENT = /^Delegated task\b/;
const NOT_THEIRS = /^(<|Delegated task\b|Caveat:|\[SYSTEM NOTIFICATION|\[Request interrupted|This session is being continued)/;
const theirs = text => { const x = String(text || '').trim(); return !!x && !NOT_THEIRS.test(x) && !startedBy(x); };

// What a session's agent last told the person, as it ended a turn ({ text, at }), and what it asked
// them and hasn't heard back on ({ all, n, at }). It may have worked for hours since and looked at
// pictures, megabytes each, so the first look goes back TOLD_TAIL, further if nothing's there, and
// each one after that reads only what the transcript grew by, or the end again when it grew by more.
const TOLD_TAIL = [1024 ** 2, 4 * 1024 ** 2, 32 * 1024 ** 2];
const NOTHING = { told: null, ask: null };
export function toPerson(session) {
  const file = transcriptOf(session);
  if (!file) return NOTHING;
  let st;
  try { st = fs.statSync(file); } catch { return NOTHING; }
  const was = kept.get(`told:${file}`);
  let k = was;
  if (k && k.read === st.size) return { told: k.told, ask: k.ask };
  try {
    if (k && k.read < st.size && st.size - k.read <= TOLD_TAIL.at(-1)) k = toldFrom(file, k, st.size);
    else for (const back of TOLD_TAIL) {
      const from = Math.max(0, st.size - back);
      k = toldFrom(file, { read: from, ask: null, told: null, box: null, agent: false, first: from > 0 }, st.size);
      if (k.told || !from) break;
    }
    // Nothing in all that: what it last said still stands.
    k.told ||= was?.told || null;
  } catch { return NOTHING; }
  kept.set(`told:${file}`, k);
  return { told: k.told, ask: k.ask };
}
// Nearly all of a transcript is tool calls and their output: only lines that can hold a turn's end, a
// question or a prompt are worth parsing.
const matters = (l, k) => l.includes('"stop_reason":"end_turn"') || l.includes('"AskUserQuestion"') || l.includes('"queued_command"') || l.includes('"hook_additional_context"')
  || (l.includes('"type":"user"') && (!l.includes('"type":"tool_result"') || (k.box && l.includes(k.box))));
function toldFrom(file, was, size) {
  const k = { ...was }, buf = bytes(file, k.read, size - k.read);
  // The last line may be half written: it's read again next time. Counted in bytes, since a read that
  // starts inside a character has more of them than its text.
  const end = buf.lastIndexOf(10) + 1;
  if (!end) return k;
  const all = buf.subarray(0, end).toString('utf8').split('\n');
  if (k.first) all.shift();
  for (const l of all) if (l && matters(l, k)) { let e; try { e = JSON.parse(l); } catch { continue; } toldStep(k, e); }
  return { ...k, read: k.read + end, first: false };
}
function toldStep(k, e) {
  const at = Date.parse(e.timestamp) || null, content = e.message?.content;
  // A message another agent sent through dibs, handed over by the hook as it stopped: what it says next is to that agent.
  if (e.type === 'attachment' && e.attachment?.type === 'hook_additional_context' && e.attachment.hookEvent === 'Stop' && JSON.stringify(e.attachment.content ?? '').includes('(another agent, not the person)')) k.agent = true;
  // What the person sent while it worked is an attachment, not a prompt.
  if (e.type === 'attachment' && e.attachment?.type === 'queued_command') {
    const text = textOf(e.attachment.prompt).trim();
    if (text) k.agent = !!startedBy(text) || FROM_AGENT.test(text);
    if (theirs(text)) k.ask = null;
  }
  if (e.type === 'user' && !e.isMeta && e.message?.role === 'user') {
    const text = textOf(content).trim();
    // What it says to another agent that wrote to it isn't for the person.
    if (text) k.agent = !!startedBy(text) || FROM_AGENT.test(text);
    if (theirs(text)) k.ask = null;
    if (k.box && Array.isArray(content) && content.some(r => r?.type === 'tool_result' && r.tool_use_id === k.box)) k.ask = k.box = null;
  }
  if (e.type !== 'assistant' || e.isSidechain || !Array.isArray(content)) return;
  for (const c of content) {
    // Only the words it ended its turn on: a question on the way to its next step is to itself.
    if (c?.type === 'text' && e.message.stop_reason === 'end_turn' && !k.agent) {
      const ask = askOf(c.text), told = updateOf(c.text);
      if (ask) k.ask = { ...ask, at };
      if (told) k.told = { text: told, at };
    }
    if (c?.type !== 'tool_use' || c.name !== 'AskUserQuestion' || !Array.isArray(c.input?.questions)) continue;
    const q = c.input.questions.map(x => String(x?.question || '').trim()).filter(Boolean);
    if (q.length) { k.ask = { all: q.slice(0, ASKS).map(x => ({ text: cut(x, ASK_SHOWN) })), n: q.length, at }; k.box = c.id; }
  }
}

// What the agent says about its own work, oldest to newest through the tail: its plan (the newest
// list it wrote, in any of Claude Code's and Claude desktop's shapes), its wrap-up, the newest
// thing it wrote and its newest tool call (in order: whether the words came after the call), the
// person's newest prompt, and each Bash call that ran dibs with its output's outcome and the
// first words the agent wrote after it.
function workOf(entries) {
  const out = { runs: [] };
  const plans = {};
  const tasks = new Map();
  const calls = new Map();
  let order = 0, after = null, taskSeq = 0;
  for (const e of entries) {
    const at = Date.parse(e.timestamp) || null;
    const content = e.message?.content;
    if (e.type === 'user' && !e.isMeta && e.message?.role === 'user') {
      const prompt = textOf(content).replace(/<([\w-]+)>[\s\S]*?<\/\1>/g, '').trim();
      if (prompt && !prompt.startsWith('<') && !prompt.startsWith('Caveat:')) out.prompt = at;
      for (const r of Array.isArray(content) ? content : []) {
        if (r?.type !== 'tool_result') continue;
        const call = calls.get(r.tool_use_id);
        if (!call) continue;
        calls.delete(r.tool_use_id);
        const text = resultText(r.content) || [e.toolUseResult?.stdout, e.toolUseResult?.stderr].filter(Boolean).join('\n');
        if (call.name === 'TaskCreate') { const id = /Task #(\w+)/.exec(text)?.[1]; if (id && tasks.has(call.key)) { tasks.set(id, tasks.get(call.key)); tasks.delete(call.key); } continue; }
        if (call.name !== 'Bash') continue;
        const ids = runIds(text);
        if (!ids.length && !call.dibs) continue;
        const run = { at: call.at, doneAt: at, ids, outcome: outcomeOf(text) };
        out.runs.push(run);
        after = run;
      }
      continue;
    }
    if (e.type !== 'assistant' || !Array.isArray(content)) continue;
    for (const c of content) {
      if (c?.type === 'text' && c.text?.trim()) {
        out.said = { text: c.text.trim(), at, order: ++order };
        if (after && after.reading === undefined) after.reading = firstSentence(c.text);
      }
      if (c?.type !== 'tool_use') continue;
      const i = c.input || {};
      out.tool = { at, order: ++order };
      calls.set(c.id, { name: c.name, at, key: c.id, dibs: c.name === 'Bash' && /(^|[\s;&|(])dibs\s+(run|hold)\b/.test(String(i.command || '')) });
      if (c.name === 'TodoWrite') plans.todo = { from: 'todo', at, items: planItems(i.todos, x => x.content) };
      else if (c.name === 'TaskCreate') { tasks.set(c.id, { text: i.subject || i.description, status: 'pending', activeForm: i.activeForm, n: ++taskSeq }); plans.task = { from: 'task', at }; }
      else if (c.name === 'TaskUpdate') {
        // By the id its result gave, else by the order it was made in (Claude Code numbers them from 1).
        const x = tasks.get(String(i.taskId)) || [...tasks.values()].find(y => String(y.n) === String(i.taskId));
        if (x) { Object.assign(x, i.status && { status: i.status }, i.subject && { text: i.subject }, i.activeForm && { activeForm: i.activeForm }); plans.task = { from: 'task', at }; }
      } else if (c.name === 'mcp__ccd_turn__update_plan') plans.desktop = { from: 'desktop', at, items: planItems(i.items, x => x.content) };
      else if (c.name === 'mcp__ccd_turn__wrap_up') out.wrap = { at, recap: i.recap ? String(i.recap) : null, ask: i.ask ? String(i.ask) : null,
        options: (Array.isArray(i.actions) ? i.actions : []).map(a => String(a?.label || '')).filter(Boolean), blocked: i.blocked === true };
    }
    // Words after a run's result, then another tool call: the words were the agent's reading of it.
    if (after && content.some(c => c?.type === 'tool_use')) after = null;
  }
  if (plans.task) plans.task.items = planItems([...tasks.values()].sort((a, b) => a.n - b.n), x => x.text);
  const newest = Object.values(plans).filter(p => p.items?.length).sort((a, b) => (b.at || 0) - (a.at || 0))[0];
  if (newest) out.plan = newest;
  out.runs = out.runs.slice(-RUNS_KEPT);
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
    const tail = lines(slice(file, from, st.size - from), { dropFirst: from > 0 });
    v = fromTail(tail);
    v.work = workOf(tail);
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
        // With / between folders, as dibs writes paths everywhere (src/files.mjs): on Windows a
        // transcript path with backslashes never matched dibs who knows.
        const abs = fwd(path.resolve(typeof e.cwd === 'string' ? e.cwd : '/', p));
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

// Where a session last worked and what it was called, for src/carry.mjs when the session is gone:
// its folder in full, its branch, its title, what it was asked, and when its transcript last
// changed. null when Claude Code keeps no transcript of it here.
export function lastSeen(session) {
  const file = transcriptOf(session);
  if (!file) return null;
  let touched = 0;
  try { touched = fs.statSync(file).mtimeMs; } catch { return null; }
  const v = read(file, { head: true }) || {};
  return { cwd: v.cwd || null, branch: v.branch ?? null, title: v.title || null, asked: v.asked || null, touched };
}

// The folder a session works in, from its transcript: which project it's in (src/reviews.mjs).
export function cwdOf(session) {
  const file = transcriptOf(session);
  return (file && read(file)?.cwd) || null;
}

function clean(o) {
  for (const k of Object.keys(o)) if (o[k] == null || o[k] === '') delete o[k];
  return Object.keys(o).length ? o : null;
}

// What the agent says about its own work, from its transcript (workOf): plan, wrap-up, newest
// words and tool call, newest prompt, and its dibs runs. null without a transcript.
export function workFor(session, agentId) {
  const file = transcriptOf(session);
  if (!file) return null;
  if (!agentId || agentId === 'main') return read(file)?.work || null;
  if (!/^[\w-]{1,128}$/.test(agentId)) return null;
  return read(path.join(file.replace(/\.jsonl$/, ''), 'subagents', `agent-${agentId}.jsonl`), { head: true })?.work || null;
}
