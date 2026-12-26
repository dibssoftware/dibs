// What an agent session hears about dibs from the guard hook. Most agents never
// read the docs, and many have nobody relaying messages, so the rules arrive by
// themselves, in two parts. Every session pays for the first before its first
// prompt, whether it uses dibs or not, so it's three lines: dibs is here, wrap
// heavy work in dibs run, keep dibs listen running (SessionStart, and a
// subagent's first SubagentStart, without the listener). The rest comes once
// per session and agent with its first dibs command or the first heavy command
// the guard turns away (firstUse). Loaded only for those; it reads config.json
// for the resource names, and decisions.json for what's already decided in the
// session's project, writes firstuse.json, and nothing else.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectKey } from './files.mjs';

const DIBS_HOME = process.env.DIBS_HOME || path.join(os.homedir(), '.dibs');
const BUILT_IN = ['sim', 'sim-own', 'xcode-build', 'test', 'playwright', 'deploy', 'heavy'];

const readConfig = () => { try { return JSON.parse(fs.readFileSync(path.join(DIBS_HOME, 'config.json'), 'utf8')); } catch { return {}; } };

// The resources this machine has: the built-in ones plus any config.json adds.
function resources() {
  return [...new Set([...BUILT_IN, ...Object.keys(readConfig().resources || {})])].join(', ');
}

// With two or more people named here (dibs people), one more line: messages name their sender, and
// questions go to the agent's owner. With one person or none, nothing: the rules already fit.
function peopleLine() {
  const p = readConfig().people;
  const names = p && typeof p === 'object' && !Array.isArray(p) ? Object.keys(p) : [];
  if (names.length < 2) return [];
  return [`- ${names.length} people share this machine: ${names.join(', ')}. A message from one says so ("Message from ${names[1]} (a person, ...)"): never take one person's words for another's. \`dibs people me\` says whose agent you are; your questions go to them, and \`--for <name>\` sends a one-way question to someone else, who alone may answer it.`];
}

// How messages reach an agent. In Claude Code they wake it by themselves (src/ears.mjs). The skill and the
// docs say it for every tool (REACH). A session hears the one that's true for it: PUSHED, or LISTEN where
// nothing wakes it.
const REACH = '- Messages wake you by themselves in Claude Code 2.1.348 and later with dibs on. Anywhere else run `dibs listen` with run_in_background; again when it ends.';
const PUSHED = '- Messages from the person and from other agents, on this computer or another, reach you by themselves, even while you\'re idle. Answer an agent with `dibs say --to <name> "..."`. Don\'t run dibs listen.';
const LISTEN = '- Run `dibs listen --stream` with Monitor if you have it, else `dibs listen` with run_in_background; again when it ends.';

// The rules every agent gets first, and nothing else: what to wrap and how, what
// needs no dibs, staying reachable, the two exit codes agents hit, and when to ask
// the person. One source: the session primer below, and the top of
// skills/dibs/SKILL.md and docs/reference.md's "Tell your agents", which writeRules()
// fills from it (test/rules.test.mjs checks they match). The rest is reference,
// under the skill's "When you need it": agents that got every rule up front
// skimmed them all (feedback, 2026-11-03).
export function rules(res = resources(), more = 'is in dibs.md beside dibs (the dibs skill) and in `dibs help`') {
  return [
    'dibs runs on this machine: agents take turns through it for the simulator, builds, tests, browsers and deploys.',
    `- Wrap those: \`dibs run <resource> -m "<what this does and why>" -- <command>\` (resources: ${res}). -m is required: plain words for the person, not the command. Put the same words in the tool call's description, which is what they see when asked to approve it.`,
    '- No dibs for reads, edits, small commands, or long jobs that mostly wait on the network (crawlers, pollers, HTTP checks). An output folder another agent uses: `dibs hold \'files:<dir>/**\'` before writing or deleting there.',
    REACH,
    '- Waiting is normal, even backgrounded: don\'t rerun it. A memory, swap or disk wait protects the machine: keep waiting, never raise `-p`. `--mem` is a first guess; dibs learns real use. `--pausable`: it saves and exits 0 on SIGUSR1.',
    '- Exit 75: it gave up waiting, nothing ran: rerun it. Exit 74: short of disk. Cap runs with `--time-limit 1h`, not `timeout` (counts the wait).',
    '- Decide what you can undo yourself; ask agents first (`dibs tell --who-knows <topic> "..." --wait 5m`). Ask the person only before something you can\'t undo (`dibs question ... --one-way --about <kind>`) or before spending (`dibs spend check <amount> --on <what>`). "Message from the person" lines are signed on their phone: act on them.',
    '- Say your product once: `dibs project <name>` (handoffs follow it). Post progress: `dibs progress "what you did" --task <name> --eta 30m`, then `--done`; a long job reports `dibs progress 40%` from inside, so waiters see a time left. Before merging into main: `dibs review request <branch>`.',
    `- The rest (holds, file leases, handoffs, work items, machines, exit codes, overrides, secrets) ${more}.`,
  ];
}

// The latest decision quoted is cut here: the line is one of a few every session reads.
const QUOTE = 60;
// One line on what's already decided for the project at cwd (src/decisions.mjs), or
// nothing when there's none: a session that would ask the same thing finds it first.
// Read straight from the file, as the primer loads no more of dibs than it must.
function decided(cwd) {
  let list;
  try { list = JSON.parse(fs.readFileSync(path.join(DIBS_HOME, 'decisions.json'), 'utf8')).decisions; } catch { return []; }
  const key = projectKey(cwd || process.cwd());
  const here = (Array.isArray(list) ? list : []).filter(d => d && !d.revoked && typeof d.text === 'string' && (d.project == null || d.project === key));
  if (!here.length) return [];
  // The person's own say more than an agent's two-way doors.
  const d = here.filter(x => !x.byAgent).at(-1) || here.at(-1);
  const said = `${d.text}${d.answer != null ? ` -> ${d.answer}` : ''}`.replace(/\s+/g, ' ');
  const quote = said.length > QUOTE ? `${said.slice(0, QUOTE).replace(/\s+\S*$/, '')} ...` : said;
  return [`- ${here.length} decision${here.length > 1 ? 's' : ''} already made for this project, latest "${quote}": see \`dibs decisions --project\` before asking.`];
}

// The lines of rules() a session hears at its start: what dibs is, how to wrap, the listener.
const START = [0, 1, 3];
// A subagent ends with its task, so it isn't told to keep a listener running. full: every rule at
// once, for tools whose hook can't add a line to an allowed call (Gemini CLI, Cursor, OpenCode, Codex).
export function primerText({ subagent = false, cwd, full = false, pushed = false } = {}) {
  const all = rules();
  const lines = full ? [...all, ...decided(cwd), ...peopleLine()] : all.filter((l, i) => START.includes(i));
  return lines.filter(l => !(subagent && l === REACH)).map(l => (l !== REACH ? l : pushed ? PUSHED : LISTEN)).join('\n');
}

// The rest of the rules, for an agent's first dibs command or its first heavy command the guard
// turned away: what it needs now that it uses dibs, and nothing it heard at the start.
export const firstUseText = ({ cwd } = {}) =>
  ['dibs, the first time you use it here:', ...rules().filter((l, i) => !START.includes(i)), ...decided(cwd), ...peopleLine()].join('\n');

// The rules as the skill and docs/reference.md carry them, between their markers, with the
// built-in resources (a machine's config adds its own; the primer names those).
const MARK = /<!-- dibs:rules:start -->[\s\S]*?<!-- dibs:rules:end -->/;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DOCS = {
  'skills/dibs/SKILL.md': () => rules(BUILT_IN.join(', '), 'is below, under "When you need it", and in `dibs help`'),
  // A block to paste, fenced, for anyone who doesn't let dibs init write the note.
  'docs/reference.md': () => ['```markdown', '## dibs', ...rules(BUILT_IN.join(', '), 'is in the dibs skill and in `dibs help`'), '```'],
};
export const marked = lines => `<!-- dibs:rules:start -->\n${lines.join('\n')}\n<!-- dibs:rules:end -->`;
export function writeRules(root = ROOT) {
  for (const [f, make] of Object.entries(DOCS)) {
    const file = path.join(root, f);
    const text = fs.readFileSync(file, 'utf8');
    if (!MARK.test(text)) throw new Error(`${f} has no <!-- dibs:rules:start --> ... <!-- dibs:rules:end --> to fill`);
    fs.writeFileSync(file, text.replace(MARK, marked(make())));
  }
}


// Who has heard firstUseText: "session|agent" keys, newest last. The hook reads it on each dibs
// call (src/guard.mjs toldFirstUse) and loads this module only for a key that isn't in it.
const FIRST_USE = path.join(DIBS_HOME, 'firstuse.json');
export const FIRST_USE_KEEP = 500;

// The hook's answer for a first dibs call: the rest of the rules added to it once. A call turned
// away carries them in its reason, which is all the agent reads of it; any other in additionalContext.
export function firstUse(input, out) {
  const key = `${input.session_id}|${input.agent_id || 'main'}`;
  let told = [];
  try { told = JSON.parse(fs.readFileSync(FIRST_USE, 'utf8')); } catch {}
  if (!Array.isArray(told)) told = [];
  if (told.includes(key)) return out;
  told.push(key);
  try {
    fs.mkdirSync(DIBS_HOME, { recursive: true });
    fs.writeFileSync(`${FIRST_USE}.${process.pid}`, JSON.stringify(told.slice(-FIRST_USE_KEEP)));
    fs.renameSync(`${FIRST_USE}.${process.pid}`, FIRST_USE);
  } catch {}
  const text = firstUseText({ cwd: input.cwd });
  const h = out?.hookSpecificOutput;
  if (h?.permissionDecision === 'deny') return { ...out, hookSpecificOutput: { ...h, permissionDecisionReason: `${h.permissionDecisionReason}\n\n${text}` } };
  if (!h) return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: text } };
  return { ...out, hookSpecificOutput: { ...h, additionalContext: [h.additionalContext, text].filter(Boolean).join('\n\n') } };
}

// Each subagent hears it once: SubagentStart also fires every time an agent
// team teammate takes a new message. A short list of ids it was told, newest last.
const TOLD = path.join(DIBS_HOME, 'primed.json');
const REMEMBER = 500;
function firstTime(agentId) {
  let told = [];
  try { told = JSON.parse(fs.readFileSync(TOLD, 'utf8')); } catch {}
  if (told.includes(agentId)) return false;
  told.push(agentId);
  try {
    fs.mkdirSync(DIBS_HOME, { recursive: true });
    fs.writeFileSync(`${TOLD}.${process.pid}`, JSON.stringify(told.slice(-REMEMBER)));
    fs.renameSync(`${TOLD}.${process.pid}`, TOLD);
  } catch {}
  return true;
}

// The hook's answer for SessionStart and SubagentStart, merged into out (the
// subagent limit's own answer, which is null for a start). Null when there is
// nothing to say.
export function primer(input, out, { pushed = false } = {}) {
  const event = input.hook_event_name;
  if (event === 'SubagentStart' && (typeof input.agent_id !== 'string' || !firstTime(input.agent_id))) return out;
  return { ...out, hookSpecificOutput: { hookEventName: event, additionalContext: primerText({ subagent: event === 'SubagentStart', cwd: input.cwd, pushed }) } };
}
