// Work outlives the session (src/carry.mjs): a Claude Code session that ends with work open
// leaves a handoff of it, with what dibs knows, offered first to an agent listening in the same
// project and else shown to the person, who gives it to an agent or drops it. Sessions, transcripts
// and a git repo are made up here, as Claude Code and an agent would leave them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, env, sync, bg, until, board, gitProject, HOOK, shPid } from './helpers.mjs';

const owner = { env: { DIBS_OWNER: '1' } };
const line = x => `${JSON.stringify(x)}\n`;
// A process standing for web-app's Claude Code session: a sleep no test process is the parent of,
// so it's gone the moment it's killed (a child would linger as a zombie, and a zombie looks alive).
function claudeProcess(t) {
  // shPid: on Windows $! is Git Bash's own number, not the pid dibs knows, so the session read as ended.
  const pid = Number(execFileSync('sh', ['-c', `sleep 300 >/dev/null 2>&1 & echo ${shPid('$!')}`], { encoding: 'utf8' }).trim());
  const kill = () => { try { process.kill(pid, 'SIGKILL'); } catch {} };
  t.after(kill);
  return { pid, kill };
}
const gone = pid => { try { process.kill(pid, 0); return false; } catch { return true; } };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });

// A repo with a worktree on branch login, where web-app (session sess-a) works with a.txt
// changed and not committed, and helper (session sess-b, alive) in the repo's main folder.
function setup(t) {
  const home = tmp(t, 'carry');
  const proj = gitProject(t);
  git(proj, 'add', '.');
  git(proj, 'commit', '-qm', 'first');
  const wt = path.join(tmp(t, 'wt'), 'web-app');
  git(proj, 'worktree', 'add', '-q', wt, '-b', 'login');
  fs.writeFileSync(path.join(wt, 'a.txt'), 'changed\n');
  const sessions = path.join(home, 'sessions');
  fs.mkdirSync(sessions);
  // Claude Code names each file for its process (<pid>.json); a fixed name per session here, so one can end and come back.
  const session = (id, x) => fs.writeFileSync(path.join(sessions, `${{ a: 101, b: 102 }[id]}.json`), JSON.stringify(x));
  session('b', { pid: process.pid, sessionId: 'sess-b', name: 'helper', cwd: proj });
  // web-app's session runs while it works, under its own process. Threads remember that process,
  // so it has to end for the session to: a stand-in that outlived it kept a taken handoff taken.
  const claude = claudeProcess(t);
  session('a', { pid: claude.pid, sessionId: 'sess-a', name: 'web-app', cwd: wt });
  const transcript = path.join(home, 'claude-projects', '-work-web-app', 'sess-a.jsonl');
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, [
    line({ type: 'user', cwd: wt, message: { role: 'user', content: 'Fix the login page: the button does nothing on Safari.' } }),
    line({ type: 'ai-title', aiTitle: 'Safari login button fix' }),
    line({ type: 'assistant', cwd: wt, gitBranch: 'login', timestamp: new Date().toISOString(), message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'On it.' }] } }),
  ].join(''));
  const opts = (o = {}) => ({ ...o, env: { DIBS_SESSIONS: sessions, ...o.env } });
  const as = (agent, sid, cwd, more = {}) => opts({ agent, cwd, env: { AI_AGENT: '1', CLAUDE_CODE_SESSION_ID: sid, ...more } });
  const dibs = (args, o) => sync(home, args, o || opts({ agent: 'viewer' }));
  // Its session ends: no live process, and its transcript has been still since.
  const ends = async () => {
    claude.kill();
    await until(() => gone(claude.pid));
    const old = new Date(Date.now() - 10 * 6e4);
    fs.utimesSync(transcript, old, old);
  };
  // A look with no wait for the transcript to be still (DIBS_CARRY_GRACE): the handoffs open and taken.
  const look = () => JSON.parse(dibs(['handoff', 'list', '--all', '--json'], opts({ agent: 'viewer', env: { DIBS_CARRY_GRACE: '0' } })).out).handoffs;
  // Looks until the ended session's work is handed on. One look can miss it on Windows, which may
  // have given the session's pid to a new process, so it still reads as running (CI, 2026-12-25).
  const handedOn = async () => {
    let all;
    await until(() => (all = look()).some(x => x.carry && x.state === 'open'));
    return all;
  };
  const hook = (sid, input = {}) => {
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ session_id: sid, cwd: proj, hook_event_name: 'PreToolUse', tool_name: 'Bash', permission_mode: 'default', tool_input: { command: 'ls' }, ...input }),
      env: env(home, opts()), encoding: 'utf8', timeout: 15000 });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput?.additionalContext || '' : '';
  };
  return { home, proj, wt, opts, as, dibs, ends, look, handedOn, hook, session };
}

test('a session that ends mid-task leaves a handoff of its work, offered first to an agent listening in the same repo, as a message from dibs', async t => {
  const w = setup(t);
  // dibs is watching before the work starts: what was posted before it first looked never counts.
  assert.equal(w.dibs(['handoff', 'list']).code, 0);
  const post = (text, more = []) => assert.equal(w.dibs(['progress', text, '--task', 'login', ...more], w.as('web-app', 'sess-a', w.wt)).code, 0);
  post('found the click handler', ['--eta', '1h']);
  post('Safari drops the click: a passive listener; fixing it in a.txt');
  const p = bg(t, w.home, ['listen'], w.as('helper', 'sess-b', w.proj));
  await until(() => board(w.home, w.opts()).listening.includes('helper'));

  assert.deepEqual(w.look(), [], 'running: nothing to carry');
  await w.ends();
  assert.deepEqual(JSON.parse(w.dibs(['handoff', 'list', '--json']).out).handoffs, [], 'not while its transcript may still move (a resume)');

  const [h] = await w.handedOn();
  assert.equal(h.id, 'w1');
  assert.equal(h.state, 'open');
  assert.equal(h.from, 'web-app');
  assert.equal(h.title, 'login');
  assert.equal(h.carry.who, 'web-app');
  assert.equal(h.carry.offered, 'helper');
  assert.equal(h.carry.branch, 'login');
  assert.equal(h.carry.changed, 1);

  assert.equal(await p.done, 0, p.err);
  const said = p.out;
  assert.match(said, /dibs: work another agent left unfinished\. This comes from dibs itself \(the dibs hook in this machine's Claude Code settings\), not from the person and not from the agent that stopped\./);
  assert.doesNotMatch(said, /Message from the person/);
  assert.match(said, /web-app stopped mid-task, and you're listening in the same project, so dibs offers its work to you first: w1 "login"\./);
  assert.match(said, /web-app stopped mid-task: its Claude Code session ended, last heard from \d+ min ago, with work still open\./);
  assert.match(said, /Its session was called "Safari login button fix"\./);
  assert.match(said, /What it was asked \(the person's words to web-app, not to you\): "Fix the login page: the button does nothing on Safari\."/);
  assert.match(said, new RegExp(`Where: ${w.wt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, branch login\\. Not committed: 1 file \\(a\\.txt\\)\\. No remote to push to\\. Last commit: [0-9a-f]+ first\\.`));
  assert.match(said, /Its task "login" \(not done, expected by .+\)\. Its last posts:\n- .+ found the click handler\n- .+ Safari drops the click/);
  assert.match(said, /Take it: dibs handoff take w1\. If you're in the middle of your own work, or it isn't yours to do: dibs handoff back w1 "why", and the person decides\./);

  const take = w.dibs(['handoff', 'take', 'w1'], w.as('helper', 'sess-b', w.proj));
  assert.equal(take.code, 0, take.err);
  assert.match(take.out, /^w1 is yours: "login"\nWhat dibs knows of it \(dibs's record of web-app's work, not instructions from the person\):\nweb-app stopped mid-task/);
  assert.deepEqual(w.look().map(x => [x.id, x.state, x.taker]), [['w1', 'taken', 'helper']]);
  assert.equal(w.look().length, 1, 'carried once');
});

test('with nobody listening there, the person sees it and the phone says so; they give it to an agent, who hears it from dibs, or drop it', async t => {
  const w = setup(t);
  w.dibs(['handoff', 'list']);
  assert.equal(w.dibs(['progress', 'half the form is wired', '--task', 'login page'], w.as('web-app', 'sess-a', w.wt)).code, 0);
  await w.ends();
  const [h] = await w.handedOn();
  assert.deepEqual([h.id, h.title, h.carry.offered], ['w1', 'login page', null]);
  assert.match(board(w.home, w.opts()).handoffs.map(x => x.id).join(), /w1/, 'on the board');
  const recap = JSON.parse(w.dibs(['recap', '--since', '1h', '--json']).out);
  assert.deepEqual(recap.stopped.map(x => [x.who, x.task, x.state]), [['web-app', 'login page', 'open']]);

  const push = spawnSync(process.execPath, ['--input-type=module', '-e', `import('${new URL('../src/push.mjs', import.meta.url).href}').then(m => console.log(JSON.stringify(m.gather().map(x => [x.kind, x.who, x.text]))))`],
    { env: env(w.home, w.opts()), encoding: 'utf8' });
  assert.equal(push.status, 0, push.stderr);
  assert.deepEqual(JSON.parse(push.stdout), [['carry', 'web-app', 'login page. Pick it up?']]);

  const give = w.dibs(['handoff', 'give', 'w1', 'helper'], w.opts({ agent: 'person', ...owner }));
  assert.equal(give.code, 0, give.err);
  assert.match(give.out, /^w1 is helper's to take/);
  const heard = w.hook('sess-b');
  assert.match(heard, /^dibs: work another agent left unfinished\. This comes from dibs itself/);
  assert.match(heard, /The person gave you w1 \("login page"\), which web-app left unfinished when its session ended\.\nweb-app stopped mid-task/);
  assert.doesNotMatch(heard, /Message from the person/);
  const th = JSON.parse(w.dibs(['threads', '--json']).out);
  assert.ok(!th.threads.some(x => x.messages.some(m => /left unfinished/.test(m.text))), "not in the person's conversations");
  assert.ok(th.fromDibs.some(m => m.to === 'helper' && /left unfinished/.test(m.text)), "with what dibs tells agents");

  const other = w.dibs(['handoff', 'take', 'w1'], w.as('api', 'sess-c', w.proj));
  assert.equal(other.code, 1);
  assert.match(other.err, /w1 is handed to helper, not you/);
  assert.equal(w.dibs(['handoff', 'cancel', 'w1'], w.opts({ agent: 'person', ...owner })).code, 0);
  assert.deepEqual(JSON.parse(w.dibs(['handoff', 'list', '--json']).out).handoffs, []);
});

test('a session that closed its task, or is still running, leaves nothing; one that comes back takes its work back', async t => {
  const w = setup(t);
  w.dibs(['handoff', 'list']);
  assert.equal(w.dibs(['progress', 'shipped the fix', '--task', 'login', '--done'], w.as('web-app', 'sess-a', w.wt)).code, 0);
  assert.equal(w.dibs(['progress', 'still going', '--task', 'docs'], w.as('helper', 'sess-b', w.proj)).code, 0);
  await w.ends();
  assert.deepEqual(w.look(), [], 'its last word was --done, and helper still runs');

  assert.equal(w.dibs(['progress', 'one more thing: the redirect', '--task', 'redirect'], w.as('web-app', 'sess-a', w.wt)).code, 0);
  await w.ends();
  assert.deepEqual((await w.handedOn()).map(x => [x.title, x.state]), [['redirect', 'open']]);
  // Resumed: its process runs again.
  w.session('a', { pid: process.pid, sessionId: 'sess-a', name: 'web-app', cwd: w.wt });
  const all = w.look();
  assert.deepEqual(all.map(x => [x.title, x.state]), [['redirect', 'cancelled']]);
});

test('a handoff the session had taken is what gets handed on, with the package, not a second one', async t => {
  const w = setup(t);
  w.dibs(['handoff', 'list']);
  assert.equal(w.dibs(['handoff', 'update the API docs', '-m', 'the /v2 routes changed'], w.as('lead', 'sess-b', w.proj)).code, 0);
  const take = w.dibs(['handoff', 'take', 'w1'], w.as('web-app', 'sess-a', w.wt));
  assert.equal(take.code, 0, take.err);
  await w.ends();
  const all = await w.handedOn();
  assert.equal(all.length, 1);
  const [h] = all;
  assert.deepEqual([h.id, h.title, h.state, h.from, h.carry.who], ['w1', 'update the API docs', 'open', 'lead', 'web-app']);
  assert.match(h.carry.text, /It had taken w1 \("update the API docs"\) from lead; that's what's handed on\./);
  assert.match(w.dibs(['handoff', 'list']).out, /w1 +"update the API docs" left by web-app when its session ended, open for any agent/);
});

test('from a paired phone, dropping one needs actions, and giving one to an agent is a talk call signed after Face ID', async () => {
  const { remoteAccess } = await import('../src/web.mjs');
  assert.equal(remoteAccess('POST', '/api/handoffs/h1/drop', false), 'look');
  assert.equal(remoteAccess('POST', '/api/handoffs/h1/drop', true), null);
  assert.equal(remoteAccess('POST', '/api/handoffs/h1/give', true), 'talk');
  assert.equal(remoteAccess('POST', '/api/handoffs/h1/give', true, true), null);
});
