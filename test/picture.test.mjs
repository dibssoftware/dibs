// Each agent in plain words (src/picture.mjs): what it's for, what it needs, what blocks it, what
// it's doing, its plan and what its runs meant, from its transcript in each shape Claude Code,
// Claude desktop and Codex write, never from a command line. Fixture transcripts stand in for the
// agents; the runs are real dibs runs, so their outcomes are matched the way they would be.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, bg, until, track, port, answers, BIN, env as envOf } from './helpers.mjs';
import { outcomeOf } from '../src/outcome.mjs';

const MIN = 6e4;
const line = x => `${JSON.stringify(x)}\n`;
const iso = at => new Date(at).toISOString();
const user = (text, at) => ({ type: 'user', timestamp: iso(at), message: { role: 'user', content: text } });
const said = (text, at) => ({ type: 'assistant', timestamp: iso(at), cwd: '/work/poker', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }] } });
const tool = (id, name, input, at) => ({ type: 'assistant', timestamp: iso(at), cwd: '/work/poker', gitBranch: 'main', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, text, at) => ({ type: 'user', timestamp: iso(at), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });

// A temp DIBS_HOME with Claude Code sessions (name -> session id) running as this test's process.
function world(t, sessions) {
  const home = tmp(t, 'picture');
  const dir = path.join(home, 'sessions');
  fs.mkdirSync(dir);
  let pid = process.pid;
  // One file per session, each under a live pid: this process and its parent.
  for (const [name, id] of Object.entries(sessions)) {
    fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ pid, sessionId: id, name, startedAt: Math.round(performance.timeOrigin), status: 'busy' }));
    pid = process.ppid;
  }
  const projects = path.join(home, 'claude-projects', '-work-poker');
  fs.mkdirSync(projects, { recursive: true });
  const codex = path.join(home, 'codex');
  const e = { DIBS_SESSIONS: dir, DIBS_CODEX_SESSIONS: codex };
  return { home, env: e, projects, codex, transcript: (id, entries) => fs.writeFileSync(path.join(projects, `${id}.jsonl`), entries.map(line).join('')) };
}
const runAs = (w, args, more = {}) => sync(w.home, ['run', ...args], { agent: '', env: { ...w.env, ...more } });
const idOf = r => Number(/#(\d+)\n$/.exec(r.err)?.[1]);
const agentsOf = w => {
  const r = sync(w.home, ['agents', '--json'], { env: w.env });
  assert.equal(r.code, 0, r.err);
  return JSON.parse(r.out).agents;
};

test("a Claude Code agent: its title, its to-do list as plan and now, and what its runs meant from their output, the agent's words or its -m", t => {
  const w = world(t, { poker: 'sess-p' });
  const sess = { CLAUDE_CODE_SESSION_ID: 'sess-p' };
  const pass = runAs(w, ['test', '-m', 'Run the full suite', '--', 'true'], sess);
  const fail = runAs(w, ['xcode-build', '-m', 'Archive the build 214', '--', 'sh', '-c', 'exit 65'], sess);
  const plain = runAs(w, ['deploy', '-m', 'Ship to staging', '--', 'sh', '-c', 'exit 3'], sess);
  assert.equal(fail.code, 65);
  const t0 = Date.now() - 20 * MIN;
  w.transcript('sess-p', [
    user('Build the poker hand tracker: parse PokerStars and GG hand histories.', t0),
    { type: 'ai-title', aiTitle: 'Poker hand tracker' },
    tool('todo1', 'TodoWrite', { todos: [
      { content: 'Write the parser', status: 'completed', activeForm: 'Writing the parser' },
      { content: 'Parse PokerStars files', status: 'in_progress', activeForm: 'Parsing hand histories' },
      { content: 'Parse GG files', status: 'pending', activeForm: 'Parsing GG files' }] }, Date.now() - 4 * MIN),
    // Each run's tool call, its output (with dibs's last line naming the job) and what the agent said after.
    tool('b1', 'Bash', { command: 'dibs run test -m "Run the full suite" -- npm test', description: 'Run the suite' }, t0 + MIN),
    result('b1', `TAP version 13\nok 1 - parses a hand\n# tests 212\n# suites 9\n# pass 212\n# fail 0\n${pass.err}`, Date.now() - 3 * MIN),
    said('All 212 pass.', Date.now() - 3 * MIN),
    tool('b2', 'Bash', { command: 'dibs run xcode-build -m "Archive the build 214" -- xcodebuild archive' }, t0 + 2 * MIN),
    result('b2', `Archiving...\n${fail.err}`, Date.now() - 2 * MIN),
    said('The archive failed: the signing certificate expired, so I renewed it.', Date.now() - 2 * MIN),
    tool('r1', 'Read', { file_path: '/work/poker/src/parser.ts' }, Date.now() - MIN),
  ]);
  const [a] = agentsOf(w);
  assert.equal(a.to, 'poker');
  assert.deepEqual(a.for, { text: 'Poker hand tracker', from: 'title' });
  assert.equal(a.state, 'working');
  assert.deepEqual([a.now.text, a.now.from], ['Parsing hand histories', 'plan']);
  assert.deepEqual([a.plan.done, a.plan.total, a.plan.from, a.plan.items.map(x => x.status)], [1, 3, 'todo', ['done', 'doing', 'todo']]);
  const byRun = Object.fromEntries(a.results.filter(r => r.from === 'run').map(r => [r.run, r]));
  assert.deepEqual([byRun[idOf(pass)].text, byRun[idOf(pass)].ok, byRun[idOf(pass)].how], ['Tests pass, 212 of 212', true, 'output']);
  assert.deepEqual([byRun[idOf(fail)].text, byRun[idOf(fail)].ok, byRun[idOf(fail)].how], ['The archive failed: the signing certificate expired, so I renewed it.', false, 'said']);
  assert.match(byRun[idOf(plain)].text, /^Ship to staging: failed after \d+s$/, 'no transcript record: its -m and whether it worked, a quick run in seconds, never "1 min"');
  assert.deepEqual(a.details.lastStep.text, 'Reading parser.ts', 'the last tool call is a detail, never the row');
  assert.doesNotMatch(JSON.stringify(a), /xcodebuild archive|npm test/, 'no command line in the picture');
});

test('Claude desktop and Task tool shapes: the newest plan wins, a wrap-up that asks is a need, a blocked one blocks, its recap is a result', t => {
  const w = world(t, { deck: 'sess-d', tasks: 'sess-t' });
  const at = Date.now() - 10 * MIN;
  w.transcript('sess-d', [
    user('Fix the Costco deck.', at),
    tool('p1', 'mcp__ccd_turn__update_plan', { items: [{ content: 'Find the deck', status: 'completed' }, { content: 'Fix slides 1 and 5', status: 'in_progress' }] }, at + MIN),
    tool('p2', 'mcp__ccd_turn__update_plan', { items: [{ content: 'Find the deck', status: 'completed' }, { content: 'Fix slides 1 and 5', status: 'completed' }, { content: 'Redesign slide 2', status: 'pending' }] }, at + 2 * MIN),
    tool('w1', 'mcp__ccd_turn__wrap_up', { recap: 'The data fixes are in the live deck. Slides 2 and 3 are still to do.', ask: 'Keep editing in Aside, or wait for deskpoke?',
      actions: [{ label: 'Keep going in Aside' }, { label: 'Wait for deskpoke' }], blocked: true }, at + 3 * MIN),
  ]);
  w.transcript('sess-t', [
    user('Add the login screen.', at),
    tool('c1', 'TaskCreate', { subject: 'Write the login view', activeForm: 'Writing the login view' }, at + MIN),
    result('c1', 'Task #1 created successfully: Write the login view', at + MIN),
    tool('c2', 'TaskCreate', { subject: 'Wire up the session', activeForm: 'Wiring up the session' }, at + MIN),
    result('c2', 'Task #2 created successfully: Wire up the session', at + MIN),
    tool('u1', 'TaskUpdate', { taskId: '1', status: 'completed' }, Date.now() - 2 * MIN),
    tool('u2', 'TaskUpdate', { taskId: '2', status: 'in_progress' }, Date.now() - 2 * MIN),
  ]);
  const list = agentsOf(w);
  const deck = list.find(a => a.to === 'deck'), tasks = list.find(a => a.to === 'tasks');
  assert.deepEqual([deck.for.text, deck.for.from], ['Fix the Costco deck.', 'prompt'], 'no title: the person\'s first prompt');
  assert.deepEqual([deck.plan.from, deck.plan.done, deck.plan.total], ['desktop', 2, 3]);
  assert.deepEqual(deck.needs.map(n => [n.kind, n.text, n.options.join('|')]), [['ask', 'Keep editing in Aside, or wait for deskpoke?', 'Keep going in Aside|Wait for deskpoke']]);
  assert.deepEqual([deck.blocked.from, deck.blocked.text], ['wrapup', 'Keep editing in Aside, or wait for deskpoke?']);
  assert.ok(deck.results.some(r => r.from === 'wrapup' && r.text === 'The data fixes are in the live deck.'));
  assert.equal(list[0].to, 'deck', 'an agent that needs the person comes first');
  assert.deepEqual([tasks.plan.from, tasks.plan.items.map(x => `${x.text}:${x.status}`)], ['task', ['Write the login view:done', 'Wire up the session:doing']]);
  assert.deepEqual([tasks.now.text, tasks.now.from], ['Wiring up the session', 'plan']);
});

test("a Codex agent: its plan, its run's outcome and its last message come from its own session file", t => {
  const w = world(t, {});
  const thread = '01a20517-6364-7163-991b-77a783d5cbb8';
  const codex = { agent: 'codex-api', env: { ...w.env, CODEX_THREAD_ID: thread } };
  assert.equal(sync(w.home, ['say', 'Porting the parser to Python.'], codex).code, 0);
  const run = sync(w.home, ['run', 'test', '-m', 'run the pytest suite', '--', 'sh', '-c', 'exit 1'], codex);
  assert.equal(run.code, 1);
  const at = Date.now() - 5 * MIN;
  const day = path.join(w.codex, '2026', '11', '26');
  fs.mkdirSync(day, { recursive: true });
  const ev = (type, payload, when = at) => ({ timestamp: iso(when), type, payload });
  fs.writeFileSync(path.join(day, `rollout-2026-11-26T10-00-00-${thread}.jsonl`), [
    ev('session_meta', { id: thread, cwd: '/work/api', git: { branch: 'port' } }),
    ev('event_msg', { type: 'user_message', message: 'Port the hand parser to Python' }),
    ev('response_item', { type: 'function_call', name: 'update_plan', call_id: 'c1', arguments: JSON.stringify({ plan: [{ step: 'Port the parser', status: 'completed' }, { step: 'Run pytest', status: 'in_progress' }] }) }),
    ev('response_item', { type: 'function_call', name: 'exec_command', call_id: 'c2', arguments: JSON.stringify({ cmd: 'dibs run test -m "run the pytest suite" -- pytest' }) }),
    ev('event_msg', { type: 'exec_command_end', call_id: 'c2', exit_code: 1,
      aggregated_output: `FAILED tests/test_parse.py::test_gg_hand - KeyError\nFAILED tests/test_parse.py::test_ante - KeyError\n==== 2 failed, 210 passed in 3.20s ====\n${run.err}` }, Date.now() - MIN),
    ev('event_msg', { type: 'task_complete', last_agent_message: 'Two GG tests still fail on antes. Everything else passes.' }, Date.now() - MIN),
  ].map(line).join(''));
  const a = agentsOf(w).find(x => x.to === 'codex-api');
  assert.ok(a, 'the Codex agent is listed');
  assert.deepEqual([a.plan.from, a.plan.done, a.plan.total], ['codex', 1, 2]);
  assert.deepEqual([a.now.text, a.now.from], ['Run pytest', 'plan']);
  const r = a.results.find(x => x.run === idOf(run));
  assert.deepEqual([r.text, r.ok], ['2 of 212 tests fail: test_gg_hand, and 1 more', false]);
  assert.ok(a.results.some(x => x.from === 'codex' && x.text === 'Two GG tests still fail on antes.'));
  assert.deepEqual([a.details.folder, a.details.app], ['api', 'codex']);
});

test('the parsers say what a run meant, for each tool, and keep tokens out', () => {
  const cases = [
    ['ℹ tests 212\nℹ pass 209\nℹ fail 3\n✖ expired token login (12ms)\n', '3 of 212 tests fail: expired token login, and 2 more', false],
    ['Tests:       2 failed, 210 passed, 212 total\n  ● Auth › rejects a bad token\n', '2 of 212 tests fail: rejects a bad token, and 1 more', false],
    [' Tests  48 passed (48)\n', 'Tests pass, 48 of 48', true],
    ['==== 210 passed, 1 skipped in 3.20s ====\n', 'Tests pass, 210 of 210', true],
    ['Executed 48 tests, with 0 failures (0 unexpected) in 2.1 (2.2) seconds\n** TEST SUCCEEDED **\n', 'Tests pass, 48 of 48', true],
    ['** ARCHIVE SUCCEEDED **\n', 'Archive worked', true],
    ["/Users/x/App/Login.swift:12:5: error: cannot find 'Session' in scope\n** BUILD FAILED **\n", "Build failed in Login.swift: cannot find 'Session' in scope", false],
    ["src/api.ts(4,7): error TS2304: Cannot find name 'token'.\nFound 3 errors in 2 files.\n", "Type check failed in api.ts: 3 errors, first: Cannot find name 'token'.", false],
    ['  12 passed (41s)\n', 'Browser tests pass, 12 of 12', true],
    ['test result: ok. 31 passed; 0 failed; 0 ignored\n', 'Tests pass, 31 of 31', true],
    ['--- FAIL: TestLogin (0.01s)\nFAIL\texample.com/auth\t0.3s\n', '1 test fails: TestLogin', false],
  ];
  for (const [out, text, ok] of cases) assert.deepEqual(outcomeOf(out, ok ? 0 : 1), { text, ok }, out);
  assert.equal(outcomeOf('hello\n', 0), null, 'output no parser knows: no guess');
  const secret = outcomeOf('/a/Keys.swift:3:1: error: bad value API_TOKEN=abcd1234secret\n** BUILD FAILED **\n', 65);
  assert.doesNotMatch(secret.text, /abcd1234secret/);
});

test('an agent waiting in line is blocked in words, one that asked the person needs them, and the person\'s dibs opens with agents', async t => {
  const w = world(t, { poker: 'sess-p' });
  const sess = { CLAUDE_CODE_SESSION_ID: 'sess-p' };
  const gate = path.join(w.home, 'gate');
  const other = bg(t, w.home, ['run', 'deploy', '-m', 'Other deploy in this test', '--', 'sh', '-c', `while [ ! -e '${gate}' ]; do sleep 0.05; done`], { agent: 'other' });
  await until(() => JSON.parse(sync(w.home, ['--json']).out).held.length === 1);
  const waiting = bg(t, w.home, ['run', 'deploy', '-m', 'Ship to staging', '--', 'true'], { agent: '', env: { ...w.env, ...sess } });
  w.transcript('sess-p', [user('Build the poker hand tracker.', Date.now() - 5 * MIN), { type: 'ai-title', aiTitle: 'Poker hand tracker' }]);
  let a;
  await until(() => (a = agentsOf(w).find(x => x.to === 'poker'))?.blocked);
  assert.deepEqual([a.blocked.from, a.blocked.text, a.blocked.purpose], ['line', 'Waiting for deploys, 1st in line', 'Ship to staging']);
  const q = sync(w.home, ['question', 'Can I upload build 214?', '--needs-you', 'Sign in to App Store Connect in Safari', '--options', 'done,cant', '--recommend', 'done', '-m', 'the upload needs it'],
    { agent: 'poker', env: { ...w.env, ...sess } });
  assert.equal(q.code, 0, q.err);
  a = agentsOf(w).find(x => x.to === 'poker');
  assert.deepEqual(a.needs.map(n => [n.kind, n.text]), [['question', 'Sign in to App Store Connect in Safari']]);
  // The person at the terminal reads agents first; an agent keeps the board it plans from.
  const person = sync(w.home, [], { agent: '', env: w.env });
  assert.match(person.out.split('\n').slice(0, 2).join('\n'), /^poker\s+Poker hand tracker\n\s+Needs you: Sign in to App Store Connect in Safari\./);
  assert.doesNotMatch(sync(w.home, [], { env: w.env }).out, /Poker hand tracker/);
  fs.writeFileSync(gate, '');
  assert.equal(await other.done, 0);
  assert.equal(await waiting.done, 0);
});

test('the page and phones read agents and one run\'s details over HTTP; a look-only phone may', async t => {
  const w = world(t, { poker: 'sess-p' });
  const r = runAs(w, ['test', '-m', 'Run the full suite', '--', 'sh', '-c', 'exit 2'], { CLAUDE_CODE_SESSION_ID: 'sess-p' });
  const id = idOf(r);
  const p = await port();
  bg(t, w.home, ['web', '--port', String(p)], { env: { ...w.env, CLAUDECODE: '1' } });
  await until(() => answers(p));
  const base = `http://127.0.0.1:${p}`;
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: sync(w.home, ['pair']).out.split('\n')[0].trim() }) });
  const auth = { Authorization: `Bearer ${(await login.json()).token}` };
  const get = async where => { const x = await fetch(base + where, { headers: auth }); return { status: x.status, json: await x.json() }; };
  const agents = await get('/api/agents');
  assert.equal(agents.status, 200);
  const a = agents.json.agents.find(x => x.to === 'poker');
  assert.deepEqual([a.for.text, a.results[0].text, a.results[0].run], ['poker', a.results[0].text, id]);
  assert.match(a.results[0].text, /^Run the full suite: failed after/);
  const run = await get(`/api/runs/${id}`);
  assert.equal(run.status, 200);
  assert.deepEqual([run.json.state, run.json.ok, run.json.code, run.json.purpose, run.json.res], ['ended', false, 2, 'Run the full suite', ['test']]);
  assert.match(run.json.outcome, /^Run the full suite: failed after/);
  assert.equal(typeof run.json.waitedMs, 'number');
  assert.equal((await get('/api/runs/999999')).status, 404);
  const web = await import('../src/web.mjs');
  assert.equal(web.remoteAccess('GET', '/api/agents', false), null);
  assert.equal(web.remoteAccess('GET', `/api/runs/${id}`, false), null);
});

test('an agent at work 20 minutes without a word about what on hears once how to post; one with a plan doesn\'t', async t => {
  const w = world(t, { quiet: 'sess-q', planned: 'sess-k' });
  const t0 = Date.now() - 25 * MIN;
  const busy = [user('Make the hand parser faster.', t0), tool('e1', 'Edit', { file_path: '/work/poker/a.ts' }, t0 + MIN), tool('e2', 'Edit', { file_path: '/work/poker/b.ts' }, Date.now() - MIN)];
  w.transcript('sess-q', busy);
  w.transcript('sess-k', [...busy.slice(0, 2), tool('td', 'TodoWrite', { todos: [{ content: 'Profile it', status: 'in_progress' }] }, t0 + 2 * MIN), busy[2]]);
  const watcher = spawn(process.execPath, [BIN, 'throttle', '--watch'], { env: envOf(w.home, { env: w.env }), stdio: 'ignore' });
  track(t, watcher);
  const notices = () => { try { return JSON.parse(fs.readFileSync(path.join(w.home, 'messages.json'), 'utf8')).messages.filter(m => m.kind === 'notice'); } catch { return []; } };
  await until(() => notices().length > 0);
  await until(() => fs.existsSync(path.join(w.home, 'nags.json')) && /unsaid:sess-q/.test(fs.readFileSync(path.join(w.home, 'nags.json'), 'utf8')));
  const got = notices();
  assert.deepEqual(got.map(n => n.session), ['sess-q']);
  assert.match(got[0].text, /Post what you're doing: dibs progress "\.\.\." --task <name>/);
});
