// dibs guard for agent tools other than Claude Code. One set of rules (src/guard.mjs
// respond, src/files.mjs), read from each tool's hook input and answered in its format:
//
//   Codex       Claude Code's own format (hooks.json, PreToolUse, permission_mode), so
//               src/guard.mjs answers it directly. Here: where its install goes, and its
//               messages, which wait under its name since Claude Code doesn't know the session.
//   Gemini CLI  ~/.gemini/settings.json: BeforeTool answers { decision, reason } or changes
//               tool_input; AfterTool and SessionStart add additionalContext.
//   Cursor      ~/.cursor/hooks.json: preToolUse answers { permission, agent_message,
//               updated_input }; postToolUse and sessionStart add additional_context.
//   OpenCode    a plugin file (below) that hands each call to the hook in a small format of
//               our own: { block }, { args } or { context }.
//
// The guard never rewrites a command (since 0.0.191): in every tool it turns a heavy one away
// with the exact dibs run line, and the tool's own approval sees the agent's retry.
//
// Loaded only for calls from these tools, and for dibs guard install and status.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { respond, guardConfig, dibsConfig, dibsCommand, logError, installed, install, remove, isComplete, HOOK_COMMAND, split, DOOR_HINT, SIM_HINT } from './guard.mjs';
import { KILL_HINT } from './util.mjs';

const DIBS_HOME = process.env.DIBS_HOME || path.join(os.homedir(), '.dibs');
const INBOX = path.join(DIBS_HOME, 'inbox.json');
const MESSAGES = path.join(DIBS_HOME, 'messages.json');
const HOOK_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dibs-guard.mjs');

// The tools whose hooks file dibs guard install writes, each with an env var that moves
// it (tests never touch the real ones). The edit tools are matched as well as the shell,
// for file leases; the after-tool hooks hand over messages.
const home = () => os.homedir();
export const TOOLS = {
  codex: {
    name: 'Codex',
    file: () => process.env.DIBS_CODEX_HOOKS || path.join(process.env.CODEX_HOME || path.join(home(), '.codex'), 'hooks.json'),
    // Edit and Write are Codex's names for apply_patch in a matcher; the call still says apply_patch.
    entries: [['PreToolUse', 'Bash|apply_patch|Edit|Write'], ['SessionStart', null]],
    handler: command => ({ type: 'command', command, timeout: 5 }),
    note: 'Codex runs it once you trust it: open /hooks in a Codex session, and again after an update changes it',
  },
  gemini: {
    name: 'Gemini CLI',
    file: () => process.env.DIBS_GEMINI_SETTINGS || path.join(home(), '.gemini', 'settings.json'),
    entries: [['BeforeTool', 'run_shell_command|write_file|replace'], ['AfterTool', 'run_shell_command|write_file|replace'], ['SessionStart', null]],
    // Gemini CLI counts a hook's timeout in milliseconds.
    handler: command => ({ name: 'dibs-guard', type: 'command', command, timeout: 5000 }),
  },
  cursor: {
    name: 'Cursor',
    file: () => process.env.DIBS_CURSOR_HOOKS || path.join(home(), '.cursor', 'hooks.json'),
    flat: true,
    top: { version: 1 },
    entries: [['preToolUse', 'Shell|Write|Delete'], ['postToolUse', 'Shell|Write|Delete'], ['sessionStart', null]],
    handler: command => ({ command, timeout: 5 }),
    // cursor-agent talks only to Cursor's servers, so no scripted model could drive it here.
    note: 'verified from shipped code, not run (cursor-agent 2026.11.22)',
  },
  opencode: {
    name: 'OpenCode',
    file: () => path.join(process.env.DIBS_OPENCODE_PLUGINS || path.join(process.env.XDG_CONFIG_HOME || path.join(home(), '.config'), 'opencode', 'plugins'), 'dibs.js'),
    plugin: true,
  },
};
export const NAMES = Object.keys(TOOLS);

// ----- answering a call -----

// What the guard says about one call in Claude Code's shape: { deny }, { command } or null.
// A command that can't be undone waits for the person's yes, when they turned dibs doors on (src/doors.mjs).
async function judge(call, vendor) {
  let h = respond(call, guardConfig(), dibsCommand())?.hookSpecificOutput;
  const cmd = call.tool_name === 'Bash' ? call.tool_input?.command || '' : '';
  if (!h && cmd && KILL_HINT.test(cmd) && guardConfig()?.kills !== false) { try { h = (await import('./kills.mjs')).gate(call)?.hookSpecificOutput; } catch (e) { logError(e, call); } }
  if (!h && cmd && SIM_HINT.test(cmd) && guardConfig()?.sims !== false) { try { h = (await import('./newsim.mjs')).gate(call, split)?.hookSpecificOutput; } catch (e) { logError(e, call); } }
  if (!h && cmd && DOOR_HINT.test(cmd) && dibsConfig().doors?.on === true) h = (await import('./doors.mjs')).gate(call, split, dibsConfig(), { vendor })?.hookSpecificOutput;
  if (h?.permissionDecision === 'deny') return { deny: outside(h.permissionDecisionReason) };
  if (typeof h?.updatedInput?.command === 'string') return { command: h.updatedInput.command };
  return null;
}

const firstPath = ti => [ti?.file_path, ti?.filePath, ti?.path, ti?.target_file].find(p => typeof p === 'string' && p);
const write = (input, file, cwd) => (file ? { ...input, tool_name: 'Write', tool_input: { file_path: file }, cwd } : null);
const bash = (input, command, cwd) => (typeof command === 'string' ? { ...input, tool_name: 'Bash', tool_input: { command }, cwd } : null);
const under = (cwd, dir) => (typeof dir === 'string' && dir ? path.resolve(typeof cwd === 'string' ? cwd : process.cwd(), dir) : cwd);

// Each adapter: which kind of event a call is (tool, after, start), the call in Claude
// Code's shape, and its answers. quiet is what to print when the guard has nothing to say.
const ADAPTERS = {
  gemini: {
    kind: i => ({ BeforeTool: 'tool', AfterTool: 'after', SessionStart: 'start' })[i.hook_event_name],
    call: i => {
      const ti = i.tool_input || {};
      if (i.tool_name === 'run_shell_command') return bash(i, ti.command, under(i.cwd, ti.dir_path));
      if (i.tool_name === 'write_file' || i.tool_name === 'replace') return write(i, firstPath(ti), i.cwd);
      return null;
    },
    tool: r => (r.deny ? { decision: 'deny', reason: r.deny }
      : { hookSpecificOutput: { hookEventName: 'BeforeTool', tool_input: { command: r.command } }, systemMessage: `dibs guard ran this through dibs: ${r.command}` }),
    context: (text, i) => ({ hookSpecificOutput: { hookEventName: i.hook_event_name, additionalContext: text } }),
    // Gemini CLI reads stdout as JSON: an empty object says nothing.
    quiet: () => ({}),
  },
  cursor: {
    kind: i => ({ preToolUse: 'tool', postToolUse: 'after', sessionStart: 'start' })[i.hook_event_name],
    call: i => {
      const ti = i.tool_input || {};
      // A Shell call's input is { command, cwd, timeout } (cursor-agent 2026.11.22, 9622.index.js createToolInput).
      const cwd = ti.cwd || i.cwd || i.workspace_roots?.[0];
      const call = { ...i, session_id: i.conversation_id };
      if (i.tool_name === 'Shell') return bash(call, ti.command, cwd);
      if (i.tool_name === 'Write' || i.tool_name === 'Delete') return write(call, firstPath(ti), cwd);
      return null;
    },
    // On a deny cursor-agent hands the model user_message, not agent_message. updated_input is
    // applied whatever permission says, so a rewrite needs no "allow".
    tool: r => (r.deny ? { permission: 'deny', user_message: r.deny, agent_message: r.deny } : { updated_input: { command: r.command } }),
    context: text => ({ additional_context: text }),
    // An empty object is a valid answer that changes nothing. Never "allow": cursor-agent sends
    // a hook's permission on to Cursor's servers, where what it does can't be read. No output
    // at all would be logged as a failed hook.
    quiet: () => ({}),
  },
  opencode: {
    kind: i => ({ 'opencode.before': 'tool', 'opencode.after': 'after', 'opencode.start': 'start' })[i.hook_event_name],
    call: i => {
      const a = i.args || {};
      const call = { hook_event_name: 'PreToolUse', session_id: i.sessionID, cwd: i.cwd };
      // OpenCode 1 calls its shell bash, OpenCode 2 shell; both take command and workdir.
      if (i.tool === 'bash' || i.tool === 'shell') return bash(call, a.command, under(i.cwd, a.workdir));
      if (i.tool === 'apply_patch' || i.tool === 'patch') return { ...call, tool_name: 'apply_patch', tool_input: { command: a.patchText } };
      if (['edit', 'write', 'multiedit'].includes(i.tool)) return write(call, firstPath(a), i.cwd);
      return null;
    },
    tool: r => (r.deny ? { block: r.deny } : { args: { command: r.command } }),
    context: text => ({ context: text }),
  },
};

export async function decideFor(vendor, input) {
  const a = ADAPTERS[vendor];
  const kind = a.kind(input);
  let out = null;
  try {
    if (kind === 'tool') {
      const call = a.call(input);
      const r = call && await judge(call, vendor);
      if (r) out = a.tool(r, input);
    } else if (kind === 'after') {
      const text = await pending();
      if (text) out = a.context(text, input);
    } else if (kind === 'start') {
      // Without dibs listen: only Claude Code keeps a background task running between turns.
      out = a.context((await import('./primer.mjs')).primerText({ subagent: true, full: true }), input);
    }
  } catch (e) { logError(e, input); }
  return out ?? a.quiet?.(kind) ?? null;
}

// Messages from the person and dibs's notices for an agent Claude Code doesn't know: they
// wait under its name ("@who" in inbox.json), and its next dibs command or tool call takes
// them. The name is the one its dibs commands go by, and any thread its session process
// started under another (a dibs command from a subfolder names it after that folder).
export async function pending() {
  let box;
  try { box = JSON.parse(fs.readFileSync(INBOX, 'utf8')); } catch { return ''; }
  if (!Object.keys(box).some(k => k.startsWith('@'))) return '';
  const { identity } = await import('./proc.mjs');
  const id = identity();
  const names = new Set([id.who]);
  if (id.spid) {
    try { for (const th of JSON.parse(fs.readFileSync(MESSAGES, 'utf8')).threads || []) if (th.spid === id.spid && !th.session) names.add(th.who); } catch {}
  }
  const waiting = [...names].filter(n => box[`@${n}`]);
  if (!waiting.length) return '';
  const { noticesFor } = await import('./talk.mjs');
  return waiting.map(noticesFor).filter(Boolean).join('\n\n');
}

// Codex: Claude Code's answer, put in Codex's terms, with any messages waiting under its name.
export async function codexAnswer(input, out) {
  const h = out?.hookSpecificOutput;
  if (h && input.hook_event_name === 'SessionStart') {
    return { ...out, hookSpecificOutput: { ...h, additionalContext: (await import('./primer.mjs')).primerText({ subagent: true, full: true }) } };
  }
  if (input.hook_event_name !== 'PreToolUse') return out;
  if (h?.permissionDecision === 'deny') return { ...out, hookSpecificOutput: { ...h, permissionDecisionReason: outside(h.permissionDecisionReason) } };
  const text = await pending();
  const context = [h?.additionalContext && outside(h.additionalContext), text].filter(Boolean).join('\n\n');
  if (!context) return out;
  return { ...out, hookSpecificOutput: { hookEventName: 'PreToolUse', ...h, additionalContext: context } };
}

// The guard's words for Claude Code, said for an agent anywhere else: no SendMessage tool, and
// no moving a waiting call to the background (outside Claude Code dibs run gives up after a while).
const outside = text => String(text)
  .replace(/Or SendMessage (.+?) and ask\./, 'Or ask them: dibs tell $1 "..."')
  .replace(/If this call reaches its timeout while waiting in the queue, Claude Code moves it to the background and tells you when it ends: don't run it again\./,
    'If dibs run gives up waiting (exit 75 or 74), your command never ran: run it again.');

// ----- the OpenCode plugin -----

const MARK = '// dibs guard for OpenCode';

// The plugin, with this Node and this hook written in: OpenCode runs plugins in its own
// runtime, which may have no node on PATH. Both plugin APIs: OpenCode 1 calls server(),
// OpenCode 2 calls setup().
export function opencodePlugin(node = path.join(nodeDir(), process.platform === 'win32' ? 'node.exe' : 'node'), hook = HOOK_BIN) {
  return `${MARK}, written by \`dibs guard install --for opencode\`. dibs guard remove --for opencode takes it out.
// Before each bash, edit, write or patch call it asks dibs's guard (${hook}): a heavy
// command outside dibs run is turned away with the exact dibs run line, and so is a write
// to a file another agent leased. Messages from the person come after the next such call,
// and every session starts with a few lines on how to use dibs. Anything that goes wrong
// here lets the call through.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const NODE = ${JSON.stringify(node)};
const HOOK = ${JSON.stringify(hook)};
const INBOX = path.join(process.env.DIBS_HOME || path.join(os.homedir(), '.dibs'), 'inbox.json');
// OpenCode 1's tools (bash, edit, write, patch) and OpenCode 2's (shell, edit, write).
const TOOLS = new Set(['bash', 'shell', 'edit', 'write', 'multiedit', 'patch', 'apply_patch']);

function ask(payload) {
  try {
    const r = spawnSync(NODE, [HOOK], { input: JSON.stringify(payload), encoding: 'utf8', timeout: 5000 });
    return r.status === 0 && r.stdout.trim() ? JSON.parse(r.stdout) : null;
  } catch { return null; }
}

function before(api, tool, args, sessionID, cwd) {
  if (!TOOLS.has(tool) || !args || typeof args !== 'object') return;
  const a = ask({ hook_event_name: 'opencode.before', api, tool, args, sessionID, cwd });
  if (a?.block) throw new Error(a.block);
  if (a?.args) Object.assign(args, a.args);
}

// Messages waiting for this agent. Asked for only when anything waits for anyone and the
// call's result has text to add them to: handing them over marks them read.
const after = (api, tool) => (TOOLS.has(tool) && fs.existsSync(INBOX) ? ask({ hook_event_name: 'opencode.after', api, tool })?.context || '' : '');

let primer = null;
const rules = () => (primer ??= ask({ hook_event_name: 'opencode.start' })?.context || '');

export default {
  id: 'dibs',
  // OpenCode 1: tool.execute.before(input, output) with output.args; after with output.output.
  async server(ctx) {
    return {
      'tool.execute.before': async (input, output) => before('v1', input.tool, output.args, input.sessionID, ctx.directory),
      'tool.execute.after': async (input, output) => {
        if (typeof output?.output !== 'string') return;
        const t = after('v1', input.tool);
        if (t) output.output += \`\\n\\n\${t}\`;
      },
      'experimental.chat.system.transform': async (input, output) => {
        if (rules() && Array.isArray(output.system)) output.system.push(rules());
      },
    };
  },
  // OpenCode 2: one event per hook (packages/plugin/src/effect/tool.ts); a finished call's
  // result.content is a string or a list of parts.
  async setup(ctx) {
    const dir = ctx.location?.directory;
    await ctx.tool.hook('execute.before', async e => before('v2', e.tool, e.input, e.sessionID, dir));
    await ctx.tool.hook('execute.after', async e => {
      const c = e.status === 'completed' ? e.result?.content : undefined;
      if (typeof c !== 'string' && !Array.isArray(c)) return;
      const t = after('v2', e.tool);
      if (t) e.result = { ...e.result, content: typeof c === 'string' ? \`\${c}\\n\\n\${t}\` : [...c, { type: 'text', text: t }] };
    });
    await ctx.session.hook('context', async e => {
      if (rules() && Array.isArray(e.system)) e.system.push({ type: 'text', text: rules() });
    });
  },
};
`;
}

const ownPlugin = file => { try { return fs.readFileSync(file, 'utf8').startsWith(MARK) ? fs.readFileSync(file, 'utf8') : null; } catch { return null; } };

// ----- install, remove, status -----

// The folder node is found in on PATH (/opt/homebrew/bin, not the versioned folder it
// links to, which an upgrade removes), else this Node's own.
function nodeDir() {
  const exe = process.platform === 'win32' ? 'node.exe' : 'node';
  for (const dir of (process.env.PATH || '').split(path.delimiter)) if (dir && path.isAbsolute(dir) && fs.existsSync(path.join(dir, exe))) return dir;
  return path.dirname(process.execPath);
}

// Every tool runs the same hook command as Claude Code's settings.json: the hook tells the
// tools apart by their input, and cursor-agent, which also runs the hooks in
// ~/.claude/settings.json, drops a Claude Code hook whose command matches one in its own file,
// so the hook runs once.
export function installFor(tool, file = TOOLS[tool].file(), command = HOOK_COMMAND) {
  const t = TOOLS[tool];
  if (!t.plugin) return install(file, command, t);
  const text = opencodePlugin();
  const old = ownPlugin(file);
  if (old === text) return `already installed in ${file}`;
  if (fs.existsSync(file) && old == null) throw new Error(`${file} is there and isn't dibs's; not touching it`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.dibs-${process.pid}`, text);
  fs.renameSync(`${file}.dibs-${process.pid}`, file);
  return `${old ? 'updated' : 'installed'} in ${file}`;
}

export function removeFor(tool, file = TOOLS[tool].file()) {
  if (!TOOLS[tool].plugin) return remove(file, TOOLS[tool]);
  // Never delete a plugin dibs didn't write.
  if (ownPlugin(file) == null) return null;
  fs.rmSync(file);
  return `removed ${file}`;
}

// { tool, name, installed, complete, file, note, viaClaude } for each tool, for dibs guard status.
// viaClaude: cursor-agent also runs the hooks in ~/.claude/settings.json, so dibs's Claude Code
// hook covers it with no file of its own (9622.index.js, the hooks loader's claude-user source).
export function statusFor(tool, file = TOOLS[tool].file()) {
  const t = TOOLS[tool];
  let on = false, whole = false, viaClaude = false;
  if (t.plugin) { const text = ownPlugin(file); on = text != null; whole = text === opencodePlugin(); }
  else { try { on = !!installed(file, t); whole = on && isComplete(file, t); } catch {} }
  if (tool === 'cursor' && !on) { try { viaClaude = !!installed(); } catch {} }
  return { tool, name: t.name, installed: on, complete: whole, file, ...(t.note && { note: t.note }), ...(viaClaude && { viaClaude }) };
}
