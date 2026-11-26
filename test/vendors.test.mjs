// dibs guard in agent tools other than Claude Code: Codex, Gemini CLI, Cursor and OpenCode.
// Each test feeds the real hook the input that tool sends (shaped as its docs show it) and
// reads the answer in that tool's format. The tools themselves never run, and their config
// files live in temp folders (test/helpers.mjs points DIBS_CODEX_HOOKS and the rest there).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, env, sync, BIN, HOOK, PERSON } from './helpers.mjs';

const TALK = path.join(path.dirname(BIN), '..', 'src', 'talk.mjs');

// The hook as each tool runs it: its JSON on stdin, as an agent called agent.
function hook(home, input, agent = 'codex-a', extra = {}) {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', timeout: 15000, env: env(home, { agent, env: extra }) });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

// A folder another agent holds a file lease on.
function leased(t) {
  const home = tmp(t);
  const dir = fs.realpathSync(tmp(t));
  const at = Date.now();
  fs.writeFileSync(path.join(home, 'state.json'), JSON.stringify({ seq: 1, queue: [],
    leases: [{ id: 1, res: [`files:${dir}`], kind: 'hold', who: 'other', agent: 'other', sessionId: 'other', start: at, expires: at + 6e5 }] }));
  return { home, dir };
}

const config = (home, guard) => fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ guard }));

// A notice from dibs queued for an agent outside Claude Code, as dibs leaves one about its jobs.
function notice(home, who, text) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { notify } from ${JSON.stringify(pathToFileURL(TALK).href)}; console.log(notify({ who: ${JSON.stringify(who)} }, 'n1', ${JSON.stringify(text)}))`],
  { env: env(home), encoding: 'utf8' });
  assert.equal(r.stdout.trim(), 'true', r.stderr);
}

// ----- Codex: https://developers.openai.com/codex/hooks -----

const codex = (command, mode = 'default', extra = {}) => ({ session_id: 'c-1', transcript_path: '/tmp/t.jsonl', cwd: '/tmp', hook_event_name: 'PreToolUse',
  model: 'gpt-5.5-codex', permission_mode: mode, turn_id: 'turn-1', tool_name: 'Bash', tool_use_id: 'call-1', tool_input: { command }, ...extra });
const patch = file => `*** Begin Patch\n*** Update File: ${file}\n@@\n-a\n+b\n*** End Patch\n`;

test('Codex: a heavy command is turned away with the exact dibs run line, and run through dibs in bypassPermissions', t => {
  const home = tmp(t);
  const deny = hook(home, codex('npm test')).hookSpecificOutput;
  assert.equal(deny.permissionDecision, 'deny');
  assert.match(deny.permissionDecisionReason, /dibs run test -m 'guard: npm test' -- npm test/);
  const allow = hook(home, codex('npm test', 'bypassPermissions')).hookSpecificOutput;
  assert.equal(allow.permissionDecision, 'allow');
  assert.equal(allow.updatedInput.command, "dibs run test -m 'guard: npm test' -- npm test");
  assert.equal(hook(home, codex('git status')), null);
});

test("Codex: apply_patch is turned away from a file another agent leased, and left alone elsewhere", t => {
  const { home, dir } = leased(t);
  const call = file => ({ ...codex(''), tool_name: 'apply_patch', tool_input: { command: patch(file) } });
  const r = hook(home, call(path.join(dir, 'a.js'))).hookSpecificOutput;
  assert.equal(r.permissionDecision, 'deny');
  assert.match(r.permissionDecisionReason, /is leased to other/);
  assert.equal(hook(home, call(path.join(tmp(t), 'b.js'))), null);
  // A patch that adds one file and moves another into the leased folder.
  const move = `*** Begin Patch\n*** Add File: ${path.join(tmp(t), 'c.js')}\n+x\n*** Update File: /tmp/old.js\n*** Move to: ${path.join(dir, 'd.js')}\n*** End Patch`;
  assert.equal(hook(home, { ...call(''), tool_input: { command: move } }).hookSpecificOutput.permissionDecision, 'deny');
});

test('Codex: a notice waiting under the agent\'s name comes with its next tool call, once', t => {
  const home = tmp(t);
  notice(home, 'codex-a', 'your job #3 used 5.0 GB.');
  assert.equal(hook(home, codex('git status'), 'codex-b'), null, "another agent doesn't get it");
  const got = hook(home, codex('git status')).hookSpecificOutput;
  assert.equal(got.hookEventName, 'PreToolUse');
  assert.match(got.additionalContext, /your job #3 used 5\.0 GB\./);
  assert.equal(hook(home, codex('git status')), null, 'once');
});

test('Codex: not beside a deny; the notice waits for the next call that runs', t => {
  const home = tmp(t);
  notice(home, 'codex-a', 'hello from dibs');
  assert.doesNotMatch(JSON.stringify(hook(home, codex('npm test'))), /hello from dibs/);
  assert.match(hook(home, codex('ls')).hookSpecificOutput.additionalContext, /hello from dibs/);
});

// ----- Gemini CLI: https://geminicli.com/docs/hooks/reference/ -----

const gemini = (tool_name, tool_input, extra = {}) => ({ session_id: 'g-1', transcript_path: '/tmp/g.json', cwd: '/tmp', hook_event_name: 'BeforeTool',
  timestamp: '2026-11-26T10:00:00.000Z', tool_name, tool_input, ...extra });

test('Gemini CLI: run_shell_command is turned away with the exact dibs run line; quick commands get an empty answer', t => {
  const home = tmp(t);
  const r = hook(home, gemini('run_shell_command', { command: 'cd ios && xcodebuild build', description: 'Build the app' }));
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /cd ios && dibs run xcode-build -m 'guard: xcodebuild build' -- xcodebuild build/);
  assert.deepEqual(hook(home, gemini('run_shell_command', { command: 'ls -la' })), {});
  assert.deepEqual(hook(home, gemini('read_file', { file_path: '/tmp/a' })), {});
});

test('Gemini CLI: with guard.rewrite "always" the command is changed through tool_input, never approved', t => {
  const home = tmp(t);
  config(home, { rewrite: 'always' });
  const r = hook(home, gemini('run_shell_command', { command: 'npx playwright test' }));
  assert.equal(r.decision, undefined, 'Gemini CLI still asks the person as it would');
  assert.equal(r.hookSpecificOutput.tool_input.command, "dibs run playwright -m 'guard: playwright test' -- npx playwright test");
});

test('Gemini CLI: write_file and replace into a leased file are turned away', t => {
  const { home, dir } = leased(t);
  for (const tool of ['write_file', 'replace']) {
    const r = hook(home, gemini(tool, { file_path: path.join(dir, 'x.ts'), content: 'a', old_string: 'a', new_string: 'b', instruction: 'x' }));
    assert.equal(r.decision, 'deny', tool);
    assert.match(r.reason, /is leased to other/);
  }
});

test('Gemini CLI: a new session hears the rules, and a notice comes after its next tool call', t => {
  const home = tmp(t);
  const start = hook(home, { session_id: 'g-1', transcript_path: '/tmp/g.json', cwd: '/tmp', hook_event_name: 'SessionStart', timestamp: '2026-11-26T10:00:00.000Z', source: 'startup' });
  assert.equal(start.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(start.hookSpecificOutput.additionalContext, /^dibs runs on this machine/);
  assert.doesNotMatch(start.hookSpecificOutput.additionalContext, /dibs listen/, 'nothing keeps a listener running between turns there');
  notice(home, 'gem', 'your run of npm test finished: exit 0');
  const after = { ...gemini('run_shell_command', { command: 'ls' }), hook_event_name: 'AfterTool', tool_response: { llmContent: 'a b' } };
  const r = hook(home, after, 'gem');
  assert.equal(r.hookSpecificOutput.hookEventName, 'AfterTool');
  assert.match(r.hookSpecificOutput.additionalContext, /finished: exit 0/);
  assert.deepEqual(hook(home, after, 'gem'), {}, 'once');
});

// ----- Cursor: https://cursor.com/docs/agent/hooks -----

const cursor = (event, extra = {}) => ({ conversation_id: 'cur-1', generation_id: 'gen-1', model: 'composer-2', hook_event_name: event, cursor_version: '3.2.0',
  workspace_roots: ['/tmp'], user_email: null, transcript_path: null, ...extra });
const shell = command => cursor('preToolUse', { tool_name: 'Shell', tool_input: { command, working_directory: '/tmp' }, tool_use_id: 'abc', cwd: '/tmp', agent_message: '' });

test('Cursor: a heavy Shell call is denied with the exact command for the agent; anything else answers allow, which approves nothing', t => {
  const home = tmp(t);
  const r = hook(home, shell('xcrun simctl boot "iPhone 17"'));
  assert.equal(r.permission, 'deny');
  assert.match(r.agent_message, /dibs run sim -m 'guard: simctl boot iPhone 17' -- xcrun simctl boot "iPhone 17"/);
  assert.match(r.user_message, /^dibs guard: simctl has to take its turn/);
  assert.deepEqual(hook(home, shell('git diff')), { permission: 'allow' });
  assert.deepEqual(hook(home, cursor('preToolUse', { tool_name: 'Read', tool_input: { path: '/tmp/a' } })), { permission: 'allow' });
});

test('Cursor: guard.rewrite "always" sends the command back as updated_input; a leased file\'s Write is denied', t => {
  const { home, dir } = leased(t);
  config(home, { rewrite: 'always' });
  const r = hook(home, shell('npm test'));
  assert.deepEqual(r, { permission: 'allow', updated_input: { command: "dibs run test -m 'guard: npm test' -- npm test", working_directory: '/tmp' } });
  const w = hook(home, cursor('preToolUse', { tool_name: 'Write', tool_input: { file_path: path.join(dir, 'a.js'), content: 'x' } }));
  assert.equal(w.permission, 'deny');
  assert.match(w.agent_message, /is leased to other/);
});

test('Cursor: sessionStart hands over the rules, and postToolUse a waiting notice', t => {
  const home = tmp(t);
  assert.match(hook(home, cursor('sessionStart', { session_id: 'cur-1', is_background_agent: false, composer_mode: 'agent' })).additional_context, /^dibs runs on this machine/);
  const post = cursor('postToolUse', { tool_name: 'Shell', tool_input: { command: 'ls' }, tool_output: '{"stdout":""}', tool_use_id: 'abc', cwd: '/tmp', duration: 12 });
  assert.deepEqual(hook(home, post, 'cur'), {});
  notice(home, 'cur', 'job #9 is paused for urgent work');
  assert.match(hook(home, post, 'cur').additional_context, /job #9 is paused/);
});

test('every tool\'s hook lets the call through when its input is broken', t => {
  const home = tmp(t);
  assert.deepEqual(hook(home, cursor('preToolUse', { tool_name: 'Shell', tool_input: null })), { permission: 'allow' });
  assert.deepEqual(hook(home, cursor('preToolUse', { tool_name: 'Shell', tool_input: { command: 42 } })), { permission: 'allow' });
  assert.deepEqual(hook(home, gemini('run_shell_command', null)), {});
  assert.equal(hook(home, { hook_event_name: 'opencode.before', tool: 'bash', args: null }), null);
  assert.equal(hook(home, { ...codex(''), tool_name: 'apply_patch', tool_input: { command: 7 } }), null);
});

// ----- OpenCode: https://opencode.ai/docs/plugins/ -----

// The plugin as OpenCode loads it, against a fake OpenCode: the hooks it registers, run
// as OpenCode would run them, with the real hook behind them.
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
  const v1 = await p.server({ directory: '/tmp' });
  await assert.rejects(v1['tool.execute.before']({ tool: 'bash', sessionID: 's', callID: 'c' }, { args: { command: 'npm test' } }),
    /dibs run test -m 'guard: npm test' -- npm test/);
  const quick = { args: { command: 'git status' } };
  await v1['tool.execute.before']({ tool: 'bash', sessionID: 's', callID: 'c' }, quick);
  assert.deepEqual(quick.args, { command: 'git status' });
  await v1['tool.execute.before']({ tool: 'read', sessionID: 's', callID: 'c' }, { args: { filePath: '/tmp/a' } });
  // OpenCode 2's API: setup() registers the same hooks.
  const hooks = {};
  await p.setup({ location: { directory: '/tmp' }, tool: { hook: async (n, f) => { hooks[n] = f; } }, session: { hook: async (n, f) => { hooks[`session.${n}`] = f; } } });
  await assert.rejects(hooks['execute.before']({ tool: 'bash', input: { command: 'xcodebuild build' } }), /dibs run xcode-build/);
  const ctx = { system: [] };
  await hooks['session.context'](ctx);
  assert.match(ctx.system[0].text, /^dibs runs on this machine/);
});

test('OpenCode: rewrite "always" changes the args in place, a leased file is refused, and a notice comes after the next call', async t => {
  const { home, dir } = leased(t);
  config(home, { rewrite: 'always' });
  const p = await plugin(t, home);
  const v1 = await p.server({ directory: '/tmp' });
  const out = { args: { command: 'npx jest', description: 'tests' } };
  await v1['tool.execute.before']({ tool: 'bash', sessionID: 's', callID: 'c' }, out);
  assert.deepEqual(out.args, { command: "dibs run test -m 'guard: jest' -- npx jest", description: 'tests' });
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
  assert.match(i.out, /for OpenCode: installed in .*opencode-plugins\/dibs\.js/);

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
