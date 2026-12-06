// dibs guard in agent tools other than Claude Code: Codex, Gemini CLI, Cursor and OpenCode.
// Each test feeds the real hook the input that tool sent (see FIXTURES below) and reads the
// answer in that tool's format. The tools themselves never run, and their config
// files live in temp folders (test/helpers.mjs points DIBS_CODEX_HOOKS and the rest there).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, env, sync, BIN, HOOK, PERSON, posixOnly } from './helpers.mjs';
import { fileRes } from '../src/files.mjs';

const TALK = path.join(path.dirname(BIN), '..', 'src', 'talk.mjs');
// OpenCode's project folder: a real one on every system (/tmp isn't a folder on Windows).
const PROJECT_DIR = os.tmpdir();
// The guard names `dibs` as agents type it only when a dibs is on PATH (src/guard.mjs dibsCommand),
// else this copy's full path. CI runners have none installed, so a stand-in goes first on PATH.
const ON_PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'dibs-onpath-'));
fs.writeFileSync(path.join(ON_PATH, 'dibs'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = ON_PATH + path.delimiter + process.env.PATH;

// The hook as each tool runs it: its JSON on stdin, as an agent called agent.
function hook(home, input, agent = 'codex-a', extra = {}) {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', timeout: 15000, env: env(home, { agent, env: extra }) });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

// A folder another agent holds a file lease on, written as dibs hold writes it (fileRes): on Windows
// with / between folders and long folder names, not the short, backslashed path a test is handed.
function leased(t) {
  const home = tmp(t);
  const dir = fs.realpathSync(tmp(t));
  const at = Date.now();
  fs.writeFileSync(path.join(home, 'state.json'), JSON.stringify({ seq: 1, queue: [],
    leases: [{ id: 1, res: [fileRes(`files:${dir}`)], kind: 'hold', who: 'other', agent: 'other', sessionId: 'other', start: at, expires: at + 6e5 }] }));
  return { home, dir };
}

const config = (home, guard) => fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ guard }));

// A notice from dibs queued for an agent outside Claude Code, as dibs leaves one about its jobs.
// Each is its own notice: dibs leaves a notice with the same key only once.
let notices = 0;
function notice(home, who, text) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { notify } from ${JSON.stringify(pathToFileURL(TALK).href)}; console.log(notify({ who: ${JSON.stringify(who)} }, 'n${++notices}', ${JSON.stringify(text)}))`],
  { env: env(home), encoding: 'utf8' });
  assert.equal(r.stdout.trim(), 'true', r.stderr);
}

// The hook's input as each tool really sent it, captured by test/live/vendors/run.mjs from
// Codex 0.167.1, Gemini CLI 0.70.0, OpenCode 1.19.6 and 2.3.0 driven against a scripted model
// (test/fixtures/vendors). Cursor's (*.from-code.json) are built from cursor-agent 2026.11.22's
// own code, which talks only to Cursor's servers and couldn't be run. The live run's folders are
// swapped for this test's: work for the captured working folder, leased for the folder another
// agent leased inside it.
const FIXTURES = path.join(path.dirname(BIN), '..', 'test', 'fixtures', 'vendors');
function fixture(name, { work = '/w', leased = `${work}/leased`, ...over } = {}) {
  // Written into JSON text, so escaped as JSON: a Windows path's backslashes broke the parse.
  const esc = p => JSON.stringify(p).slice(1, -1);
  const text = fs.readFileSync(path.join(FIXTURES, `${name}.json`), 'utf8')
    .replace(/\/private\/tmp\/dibs-vendors-live\/[^/"]+\/(work\/)?leased/g, () => esc(leased))
    .replace(/\/private\/tmp\/dibs-vendors-live\/[^/"]+\/work/g, () => esc(work));
  return { ...JSON.parse(text), ...over };
}
const withCommand = (input, command) => ({ ...input, tool_input: { ...input.tool_input, command } });

// ----- Codex 0.167.1 -----

test('Codex: a heavy command is turned away with the exact line, whether Codex asks for approval or not', t => {
  const home = tmp(t);
  // codex exec runs with approval "never", which Codex's hooks call bypassPermissions (codex-rs/core/src/hook_runtime.rs).
  const real = fixture('codex-pre-bash');
  assert.equal(real.permission_mode, 'bypassPermissions');
  const bypass = hook(home, real).hookSpecificOutput;
  assert.equal(bypass.permissionDecision, 'deny', 'never rewritten: only the agent knows what to put in -m');
  assert.match(bypass.permissionDecisionReason, /dibs run xcode-build -m '<what this does and why, in plain words>' -- xcodebuild build/);
  // Any other approval policy is "default" there.
  const deny = hook(home, { ...real, permission_mode: 'default' }).hookSpecificOutput;
  assert.equal(deny.permissionDecision, 'deny');
  assert.match(deny.permissionDecisionReason, /dibs run xcode-build -m '<what this does and why, in plain words>' -- xcodebuild build/);
  assert.equal(hook(home, withCommand(real, 'git status')), null);
});

test('Codex: apply_patch is turned away from a file another agent leased, and left alone elsewhere', t => {
  const { home, dir } = leased(t);
  const real = fixture('codex-pre-apply-patch', { leased: dir });
  assert.equal(real.tool_name, 'apply_patch');
  const r = hook(home, real).hookSpecificOutput;
  assert.equal(r.permissionDecision, 'deny');
  assert.match(r.permissionDecisionReason, /is leased to other/);
  assert.match(r.permissionDecisionReason, /Or ask them: dibs tell other "\.\.\."/, 'Codex has no SendMessage');
  const elsewhere = tmp(t);
  assert.equal(hook(home, fixture('codex-pre-apply-patch', { leased: elsewhere })), null);
  // A patch that moves a file into the leased folder.
  const move = `*** Begin Patch\n*** Update File: ${path.join(elsewhere, 'old.js')}\n*** Move to: ${path.join(dir, 'd.js')}\n*** End Patch`;
  assert.equal(hook(home, withCommand(real, move)).hookSpecificOutput.permissionDecision, 'deny');
});

test("Codex: a notice waiting under the agent's name comes with its next call that runs, once", t => {
  const home = tmp(t);
  const real = { ...fixture('codex-pre-bash'), permission_mode: 'default' };
  notice(home, 'codex-a', 'your job #3 used 5.0 GB.');
  assert.equal(hook(home, withCommand(real, 'ls'), 'codex-b'), null, "another agent doesn't get it");
  assert.doesNotMatch(JSON.stringify(hook(home, real)), /5\.0 GB/, 'not beside a deny');
  const got = hook(home, withCommand(real, 'ls')).hookSpecificOutput;
  assert.equal(got.hookEventName, 'PreToolUse');
  assert.equal(got.permissionDecision, undefined, 'context alone: an "allow" without updatedInput is an error to Codex');
  assert.match(got.additionalContext, /your job #3 used 5\.0 GB\./);
  assert.equal(hook(home, withCommand(real, 'ls')), null, 'once');
});

test("Codex: a new session hears the rules, without Claude Code's dibs listen", t => {
  const start = hook(tmp(t), fixture('codex-session-start')).hookSpecificOutput;
  assert.equal(start.hookEventName, 'SessionStart');
  assert.match(start.additionalContext, /^dibs runs on this machine/);
  assert.doesNotMatch(start.additionalContext, /dibs listen/);
});

// ----- Gemini CLI 0.70.0 -----

test('Gemini CLI: run_shell_command is turned away with the exact dibs run line; quick commands get an empty answer', t => {
  const home = tmp(t);
  const real = fixture('gemini-before-shell');
  assert.equal(real.tool_name, 'run_shell_command');
  const r = hook(home, withCommand(real, 'cd ios && xcodebuild build'));
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /cd ios && dibs run xcode-build -m '<what this does and why, in plain words>' -- xcodebuild build/);
  assert.deepEqual(hook(home, withCommand(real, 'ls -la')), {});
  assert.deepEqual(hook(home, { ...real, tool_name: 'read_file', tool_input: { file_path: '/w/a' } }), {});
});

test('Gemini CLI: guard.rewrite "always" is no longer read: the command is still turned away', t => {
  const home = tmp(t);
  config(home, { rewrite: 'always' });
  const r = hook(home, withCommand(fixture('gemini-before-shell'), 'npx playwright test'));
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /dibs run playwright -m '<what this does and why, in plain words>' -- npx playwright test/);
});

test('Gemini CLI: write_file and replace into a leased file are turned away', t => {
  const { home, dir } = leased(t);
  const real = fixture('gemini-before-write-file', { leased: dir });
  for (const tool of ['write_file', 'replace']) {
    const r = hook(home, { ...real, tool_name: tool });
    assert.equal(r.decision, 'deny', tool);
    assert.match(r.reason, /is leased to other/);
  }
});

test('Gemini CLI: a new session hears the rules, and a notice comes after its next tool call', t => {
  const home = tmp(t);
  const start = hook(home, fixture('gemini-session-start'));
  assert.equal(start.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(start.hookSpecificOutput.additionalContext, /^dibs runs on this machine/);
  assert.doesNotMatch(start.hookSpecificOutput.additionalContext, /dibs listen/, 'nothing keeps a listener running between turns there');
  const after = fixture('gemini-after-shell');
  assert.deepEqual(hook(home, after, 'gem'), {});
  notice(home, 'gem', 'your run of npm test finished: exit 0');
  const r = hook(home, after, 'gem');
  assert.equal(r.hookSpecificOutput.hookEventName, 'AfterTool');
  assert.match(r.hookSpecificOutput.additionalContext, /finished: exit 0/);
  assert.deepEqual(hook(home, after, 'gem'), {}, 'once');
});

// ----- Cursor (cursor-agent 2026.11.22, from its code) -----

// cursor-agent runs a command hook as `<command> <<'CURSOR_HOOK_EOF'` with the JSON between (9622.index.js).
function cursorHook(home, input, agent = 'cur') {
  const r = spawnSync('/bin/sh', ['-c', `${JSON.stringify(process.execPath)} ${JSON.stringify(HOOK)} <<'CURSOR_HOOK_EOF'\n${JSON.stringify(input)}\nCURSOR_HOOK_EOF`],
    { encoding: 'utf8', timeout: 15000, env: env(home, { agent }) });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

test('Cursor: a heavy Shell call is denied with the exact command in user_message, which is what cursor-agent shows the model; anything else is an empty answer', { skip: posixOnly('the heredoc cursor-agent uses is sh') }, t => {
  const home = tmp(t);
  const real = fixture('cursor-pre-shell.from-code');
  const r = cursorHook(home, withCommand(real, 'xcrun simctl boot "iPhone 17"'));
  assert.equal(r.permission, 'deny');
  assert.match(r.user_message, /dibs run sim -m '<what this does and why, in plain words>' -- xcrun simctl boot "iPhone 17"/);
  assert.deepEqual(cursorHook(home, withCommand(real, 'git diff')), {}, 'never "allow"');
  assert.deepEqual(cursorHook(home, { ...real, tool_name: 'Read', tool_input: { file_path: '/w/a' } }), {});
});

test('Cursor: guard.rewrite "always" is no longer read, so a heavy command is still denied; a leased file\'s Write is denied', { skip: posixOnly('the heredoc cursor-agent uses is sh') }, t => {
  const { home, dir } = leased(t);
  config(home, { rewrite: 'always' });
  const sh = cursorHook(home, withCommand(fixture('cursor-pre-shell.from-code'), 'npm test'));
  assert.equal(sh.permission, 'deny');
  assert.match(sh.user_message, /dibs run test -m '<what this does and why, in plain words>' -- npm test/);
  const w = cursorHook(home, fixture('cursor-pre-write.from-code', { leased: dir }));
  assert.equal(w.permission, 'deny');
  assert.match(w.user_message, /is leased to other/);
});

test('Cursor: sessionStart hands over the rules, and postToolUse a waiting notice', { skip: posixOnly('the heredoc cursor-agent uses is sh') }, t => {
  const home = tmp(t);
  assert.match(cursorHook(home, fixture('cursor-session-start.from-code')).additional_context, /^dibs runs on this machine/);
  const post = fixture('cursor-post-shell.from-code');
  assert.deepEqual(cursorHook(home, post), {});
  notice(home, 'cur', 'job #9 is paused for urgent work');
  assert.match(cursorHook(home, post).additional_context, /job #9 is paused/);
});

test("every tool's hook lets the call through when its input is broken", t => {
  const home = tmp(t);
  const cur = fixture('cursor-pre-shell.from-code');
  assert.deepEqual(hook(home, { ...cur, tool_input: null }), {});
  assert.deepEqual(hook(home, withCommand(cur, 42)), {});
  assert.deepEqual(hook(home, { ...fixture('gemini-before-shell'), tool_input: null }), {});
  assert.equal(hook(home, { ...fixture('opencode2-before-shell'), args: null }), null);
  assert.equal(hook(home, withCommand(fixture('codex-pre-apply-patch'), 7)), null);
});

// ----- OpenCode 1.19.6 and 2.3.0: what the plugin sends the hook -----

test('OpenCode: the calls the plugin captured from both versions are turned away, and a notice comes after the next one', t => {
  const { home, dir } = leased(t);
  for (const v of ['opencode1', 'opencode2']) {
    const shell = fixture(`${v}-before-${v === 'opencode1' ? 'bash' : 'shell'}`);
    assert.match(hook(home, shell).block, /dibs run xcode-build -m '<what this does and why, in plain words>' -- xcodebuild build/, v);
    assert.equal(hook(home, { ...shell, args: { ...shell.args, command: 'echo quick' } }), null, v);
    assert.match(hook(home, fixture(`${v}-before-write`, { leased: dir })).block, /is leased to other/, v);
    const after = fixture(`${v}-after-${v === 'opencode1' ? 'bash' : 'shell'}`);
    notice(home, 'oc', `notice for ${v}`);
    assert.match(hook(home, after, 'oc').context, new RegExp(`notice for ${v}`));
  }
});

// ----- the OpenCode plugin -----

// The plugin as OpenCode loads it, against a fake OpenCode: the hooks it registers, run
// as OpenCode would run them, with the real hook behind them. Event shapes: OpenCode 1.19.6's
// tool.execute.before(input, output), and 2.3.0's one event per hook
// (packages/plugin/src/effect/tool.ts), both as test/live/vendors/run.mjs saw them.
async function plugin(t, home) {
  const dir = path.join(home, 'opencode-plugins');
  const r = sync(home, ['guard', 'install', '--for', 'opencode'], { env: PERSON.env });
  assert.equal(r.code, 0, r.err);
  // The plugin reads DIBS_HOME when it loads and passes its environment to the hook.
  const saved = { ...process.env };
  Object.assign(process.env, env(home, { agent: 'oc' }));
  t.after(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); });
  return (await import(`${pathToFileURL(path.join(dir, 'dibs.js')).href}?${Date.now()}`)).default;
}

test('OpenCode: the plugin turns a heavy bash call away by throwing, the way OpenCode blocks a tool', async t => {
  const home = tmp(t);
  const p = await plugin(t, home);
  const v1 = await p.server({ directory: PROJECT_DIR });
  await assert.rejects(v1['tool.execute.before']({ tool: 'bash', sessionID: 's', callID: 'c' }, { args: { command: 'npm test' } }),
    /dibs run test -m '<what this does and why, in plain words>' -- npm test/);
  const quick = { args: { command: 'git status' } };
  await v1['tool.execute.before']({ tool: 'bash', sessionID: 's', callID: 'c' }, quick);
  assert.deepEqual(quick.args, { command: 'git status' });
  await v1['tool.execute.before']({ tool: 'read', sessionID: 's', callID: 'c' }, { args: { filePath: '/tmp/a' } });
  // OpenCode 2: setup() registers the same hooks; its shell tool is "shell".
  const hooks = await v2(p);
  const call = { tool: 'shell', sessionID: 'ses_1', agent: 'build', messageID: 'msg_1', id: 'call_1' };
  await assert.rejects(hooks['execute.before']({ ...call, input: { command: 'xcodebuild build' } }), /dibs run xcode-build/);
  const ctx = { sessionID: 'ses_1', system: [], messages: [] };
  await hooks['session.context'](ctx);
  assert.match(ctx.system[0].text, /^dibs runs on this machine/);
});

// OpenCode 2's hooks as setup() registers them.
async function v2(p) {
  const hooks = {};
  await p.setup({ location: { directory: PROJECT_DIR }, tool: { hook: async (n, f) => { hooks[n] = f; } }, session: { hook: async (n, f) => { hooks[`session.${n}`] = f; } } });
  return hooks;
}

test('OpenCode 2: a write into a leased file is refused, a heavy command is refused even with rewrite "always", and a notice is added to a finished call\'s content only', async t => {
  const { home, dir } = leased(t);
  config(home, { rewrite: 'always' });
  const hooks = await v2(await plugin(t, home));
  const call = { sessionID: 'ses_1', agent: 'build', messageID: 'msg_1', id: 'call_1' };
  await assert.rejects(hooks['execute.before']({ ...call, tool: 'write', input: { path: path.join(dir, 'x.txt'), content: 'hi' } }), /is leased to other/);
  const shell = { ...call, tool: 'shell', input: { command: 'npm test', workdir: '/tmp' } };
  await assert.rejects(hooks['execute.before'](shell), /dibs run test -m '<what this does and why, in plain words>' -- npm test/);
  assert.deepEqual(shell.input, { command: 'npm test', workdir: '/tmp' });
  notice(home, 'oc', 'v2 notice');
  const failed = { ...call, tool: 'shell', input: {}, status: 'error', error: { message: 'boom' } };
  await hooks['execute.after'](failed);
  const done = { ...call, tool: 'shell', input: {}, status: 'completed', result: { content: 'quick\n' } };
  await hooks['execute.after'](done);
  assert.match(done.result.content, /^quick\n\n[\s\S]*v2 notice/, 'a failed call left the notice waiting for this one');
  const parts = { ...call, tool: 'shell', input: {}, status: 'completed', result: { content: [{ type: 'text', text: 'x' }] } };
  notice(home, 'oc', 'second notice');
  await hooks['execute.after'](parts);
  assert.equal(parts.result.content.at(-1).type, 'text');
  assert.match(parts.result.content.at(-1).text, /second notice/);
});

test('OpenCode 1: rewrite "always" no longer changes the args, the call is refused, a leased file is refused, and a notice comes after the next call', async t => {
  const { home, dir } = leased(t);
  config(home, { rewrite: 'always' });
  const p = await plugin(t, home);
  const v1 = await p.server({ directory: PROJECT_DIR });
  const out = { args: { command: 'npx jest', description: 'tests' } };
  await assert.rejects(v1['tool.execute.before']({ tool: 'bash', sessionID: 's', callID: 'c' }, out), /dibs run test -m '<what this does and why, in plain words>' -- npx jest/);
  assert.deepEqual(out.args, { command: 'npx jest', description: 'tests' });
  await assert.rejects(v1['tool.execute.before']({ tool: 'edit', sessionID: 's', callID: 'c' }, { args: { filePath: path.join(dir, 'a.ts'), oldString: 'a', newString: 'b' } }),
    /is leased to other/);
  notice(home, 'oc', 'your deploy finished: exit 0');
  const res = { title: 'ls', output: 'a b', metadata: {} };
  await v1['tool.execute.after']({ tool: 'bash', sessionID: 's', callID: 'c' }, res);
  assert.match(res.output, /^a b\n\n[\s\S]*your deploy finished: exit 0/);
  const system = [];
  await v1['experimental.chat.system.transform']({}, { system });
  assert.match(system[0], /^dibs runs on this machine/);
});

// ----- install, status, remove -----

test('dibs guard install --for writes each tool\'s own hooks file, keeps what else is there, and status and remove follow', t => {
  const home = tmp(t);
  const cli = (...args) => sync(home, ['guard', ...args], { env: PERSON.env });
  const files = { codex: path.join(home, 'codex-hooks.json'), gemini: path.join(home, 'gemini-settings.json'), cursor: path.join(home, 'cursor-hooks.json') };
  fs.writeFileSync(files.gemini, JSON.stringify({ theme: 'Default', hooks: { BeforeTool: [{ matcher: 'write_file', hooks: [{ name: 'mine', type: 'command', command: './mine.sh' }] }] } }));
  fs.writeFileSync(files.cursor, JSON.stringify({ version: 1, hooks: { afterFileEdit: [{ command: './format.sh' }] } }));
  const before = { gemini: fs.readFileSync(files.gemini, 'utf8'), cursor: fs.readFileSync(files.cursor, 'utf8') };

  assert.equal(cli('status').code, 1, 'nothing covered yet');
  const i = cli('install', '--for', 'codex,gemini,cursor,opencode');
  assert.equal(i.code, 0, i.err);
  assert.match(i.out, /for Codex: installed in .*codex-hooks\.json\. Codex runs it once you trust it: open \/hooks/);
  assert.match(i.out, /for OpenCode: installed in .*opencode-plugins[\\/]dibs\.js/);

  const c = JSON.parse(fs.readFileSync(files.codex, 'utf8'));
  assert.equal(c.hooks.PreToolUse[0].matcher, 'Bash|apply_patch|Edit|Write');
  assert.match(c.hooks.PreToolUse[0].hooks[0].command, /dibs-guard\.mjs'?$/);
  assert.deepEqual(Object.keys(c.hooks), ['PreToolUse', 'SessionStart']);

  const g = JSON.parse(fs.readFileSync(files.gemini, 'utf8'));
  assert.equal(g.theme, 'Default');
  assert.equal(g.hooks.BeforeTool[0].hooks[0].name, 'mine', "the person's own hook stays first");
  assert.deepEqual(g.hooks.BeforeTool[1].hooks[0], { name: 'dibs-guard', type: 'command', command: g.hooks.BeforeTool[1].hooks[0].command, timeout: 5000 });
  assert.deepEqual(Object.keys(g.hooks), ['BeforeTool', 'AfterTool', 'SessionStart']);

  const cu = JSON.parse(fs.readFileSync(files.cursor, 'utf8'));
  assert.equal(cu.version, 1);
  assert.deepEqual(cu.hooks.afterFileEdit, [{ command: './format.sh' }]);
  assert.equal(cu.hooks.preToolUse[0].matcher, 'Shell|Write|Delete');
  assert.match(cu.hooks.preToolUse[0].command, /dibs-guard\.mjs'?$/);
  assert.ok(cu.hooks.sessionStart && cu.hooks.postToolUse);

  assert.match(cli('install', '--for', 'gemini').out, /already installed/);
  const st = cli('status');
  assert.equal(st.code, 0, 'covered somewhere');
  assert.match(st.out, /^dibs guard is off: it isn't in .*\nOther agent tools:\n  Codex: on \(in .*codex-hooks\.json\)\. Codex runs it once you trust it/);
  assert.match(st.out, /\n  Gemini CLI: on .*\n  Cursor: on .*\n  OpenCode: on \(in .*dibs\.js\)\.\n$/);
  const json = JSON.parse(cli('status', '--json').out);
  assert.deepEqual(json.tools.map(x => [x.tool, x.installed, x.complete]), [['codex', true, true], ['gemini', true, true], ['cursor', true, true], ['opencode', true, true]]);
  assert.equal(cli('status', '--for', 'cursor').code, 0);
  // Cursor's CLI couldn't be run here: every place that says how sure dibs is says so.
  assert.match(cli('status', '--for', 'cursor').out, /^Cursor: on .*verified from shipped code, not run/);
  assert.match(json.tools.find(x => x.tool === 'cursor').note, /verified from shipped code, not run/);
  assert.match(fs.readFileSync(path.join(import.meta.dirname, '..', 'docs', 'guard.md'), 'utf8'), /\| Cursor \| cursor-agent [\d.]+, verified from shipped code, not run \|/);

  const r = cli('remove', '--for', 'codex,gemini,cursor,opencode');
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readFileSync(files.gemini, 'utf8').trim(), JSON.stringify(JSON.parse(before.gemini), null, 2));
  assert.deepEqual(JSON.parse(fs.readFileSync(files.cursor, 'utf8')), JSON.parse(before.cursor));
  assert.ok(!fs.existsSync(path.join(home, 'opencode-plugins', 'dibs.js')));
  assert.equal(cli('status', '--for', 'gemini').code, 1);
  assert.match(cli('status', '--for', 'gemini').err, /^Gemini CLI: off\. Turn it on: dibs guard install --for gemini/);
  assert.equal(cli('install', '--for', 'aider').code, 2);
});

test("dibs guard never overwrites or removes an OpenCode plugin it didn't write", t => {
  const home = tmp(t);
  const file = path.join(home, 'opencode-plugins', 'dibs.js');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, 'export default {}\n');
  const cli = (...args) => sync(home, ['guard', ...args], { env: PERSON.env });
  assert.match(cli('install', '--for', 'opencode').err, /isn't dibs's; not touching it/);
  assert.equal(cli('remove', '--for', 'opencode').code, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'export default {}\n');
});
