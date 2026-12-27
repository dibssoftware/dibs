// What an agent is, for the person's screens: read from Claude Code's transcripts by
// dibs threads --json (and so the page and the apps), never posted by the agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp, sync } from './helpers.mjs';
import { doing, modelName } from '../src/about.mjs';

const line = x => `${JSON.stringify(x)}\n`;
const assistant = (content, at) => ({ type: 'assistant', timestamp: new Date(at).toISOString(), cwd: '/work/web-app', gitBranch: 'fix-login',
  message: { role: 'assistant', model: 'claude-opus-5-5', content } });

// When this process began, as Claude Code writes it for a session, resumed ones too (src/proc.mjs makeSessionAlive).
const STARTED = Math.round(performance.timeOrigin);

function setup(t) {
  const home = tmp(t, 'about');
  const sessions = path.join(home, 'sessions');
  fs.mkdirSync(sessions);
  fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'sess-a', name: 'web-app', startedAt: STARTED }));
  const dir = path.join(home, 'claude-projects', '-work-web-app');
  fs.mkdirSync(path.join(dir, 'sess-a', 'subagents'), { recursive: true });
  // A long tool output first, so the newest lines are only in the transcript's tail.
  fs.writeFileSync(path.join(dir, 'sess-a.jsonl'), [
    line({ type: 'queue-operation' }),
    line({ type: 'user', message: { role: 'user', content: '<system-reminder>not this</system-reminder>Fix the login page: the button does nothing on Safari.' } }),
    line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'x'.repeat(400_000) }] } }),
    line({ type: 'ai-title', aiTitle: 'Safari login button fix' }),
    line(assistant([{ type: 'text', text: 'Running them.' }, { type: 'tool_use', name: 'Bash', input: { command: 'TOKEN=abc123 npm test', description: 'Run the login tests' } }], 1_700_000_100_000)),
  ].join(''));
  fs.writeFileSync(path.join(dir, 'sess-a', 'subagents', 'agent-a7f3e9c.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Find the click handler', finished: false }));
  fs.writeFileSync(path.join(dir, 'sess-a', 'subagents', 'agent-a7f3e9c.jsonl'), [
    line({ type: 'user', message: { role: 'user', content: 'Find where the login button click is handled and why Safari drops it.' } }),
    line(assistant([{ type: 'tool_use', name: 'Read', input: { file_path: '/work/web-app/src/login.tsx' } }], 1_700_000_090_000)),
  ].join(''));
  return { home, env: { DIBS_SESSIONS: sessions } };
}

test('each thread says what its agent is: the session title, project, branch, model, what it was asked and doing; a subagent its brief', t => {
  const w = setup(t);
  assert.equal(sync(w.home, ['say', 'looking at the login page'], { agent: 'web-app', env: { ...w.env, CLAUDE_CODE_SESSION_ID: 'sess-a' } }).code, 0);
  assert.equal(sync(w.home, ['progress', 'found the handler', '--task', 'login', '--eta', '20m'], { agent: 'web-app', env: { ...w.env, CLAUDE_CODE_SESSION_ID: 'sess-a' } }).code, 0);
  const r = sync(w.home, ['threads', '--json'], { agent: 'viewer', env: w.env });
  assert.equal(r.code, 0, r.err);
  const main = JSON.parse(r.out).threads.find(th => th.agentId === 'main');
  assert.deepEqual(main.about, {
    title: 'Safari login button fix', project: 'web-app', branch: 'fix-login', model: 'Opus 5.5', started: STARTED,
    asked: 'Fix the login page: the button does nothing on Safari.', now: { text: 'Run the login tests', at: 1_700_000_100_000 },
  });
  assert.doesNotMatch(r.out, /abc123/, 'a command line never reaches the screens: it can carry a token');
  assert.deepEqual([main.task.name, main.task.text, main.task.state], ['login', 'found the handler', 'doing']);
  assert.ok(main.task.eta > Date.now());
});

test("a subagent's thread carries its kind and the brief its lead gave it", t => {
  const w = setup(t);
  // The guard sees which subagent runs dibs say; dibs say claims that note.
  const hook = { session_id: 'sess-a', cwd: '/work/web-app', hook_event_name: 'PreToolUse', tool_name: 'Bash', permission_mode: 'default',
    tool_input: { command: 'dibs say "found it"' }, agent_id: 'a7f3e9c', agent_type: 'Explore' };
  const g = sync(w.home, ['guard'], { agent: 'web-app', env: w.env, input: JSON.stringify(hook) });
  assert.equal(g.code, 0, g.err);
  assert.equal(sync(w.home, ['say', 'found it'], { agent: 'web-app', env: { ...w.env, CLAUDE_CODE_SESSION_ID: 'sess-a' } }).code, 0);
  const sub = JSON.parse(sync(w.home, ['threads', '--json'], { agent: 'viewer', env: w.env }).out).threads.find(th => th.agentId !== 'main');
  assert.ok(sub, "the subagent has its own thread");
  assert.deepEqual(sub.about, {
    kind: 'Explore', brief: 'Find the click handler', model: 'Opus 5.5', project: 'web-app', branch: 'fix-login',
    asked: 'Find where the login button click is handled and why Safari drops it.', now: { text: 'Reading login.tsx', at: 1_700_000_090_000 },
    lead: 'Safari login button fix',
  });
});

test('what an agent is doing, in words: tools by what they touch, never a command line', () => {
  assert.equal(doing('Bash', { command: 'curl -H "Authorization: Bearer x" api' }), 'Running a command');
  assert.equal(doing('Edit', { file_path: '/a/b/Lists.swift' }), 'Editing Lists.swift');
  assert.equal(doing('Agent', { description: 'Audit the web page' }), 'Started a subagent: Audit the web page');
  assert.equal(doing('WebFetch', { url: 'https://dibs.cc/docs' }), 'Reading dibs.cc');
  assert.equal(doing('mcp__plugin_xcode-integration_xcode__BuildProject', {}), 'Using xcode integration xcode: BuildProject');
  assert.deepEqual([modelName('claude-opus-5-5'), modelName('claude-haiku-4-5-20251001'), modelName('claude-sonnet-5'), modelName('gpt-5')], ['Opus 5.5', 'Haiku 4.5', 'Sonnet 5', 'gpt-5']);
});

test('a subagent Claude Code marks finished reads ended, though its session still runs', t => {
  const w = setup(t);
  const meta = path.join(w.home, 'claude-projects', '-work-web-app', 'sess-a', 'subagents', 'agent-a7f3e9c.meta.json');
  fs.writeFileSync(meta, JSON.stringify({ agentType: 'Explore', description: 'Find the click handler', finished: true }));
  const hook = { session_id: 'sess-a', cwd: '/work/web-app', hook_event_name: 'PreToolUse', tool_name: 'Bash', permission_mode: 'default',
    tool_input: { command: 'dibs say "found it"' }, agent_id: 'a7f3e9c', agent_type: 'Explore' };
  assert.equal(sync(w.home, ['guard'], { agent: 'web-app', env: w.env, input: JSON.stringify(hook) }).code, 0);
  assert.equal(sync(w.home, ['say', 'found it'], { agent: 'web-app', env: { ...w.env, CLAUDE_CODE_SESSION_ID: 'sess-a' } }).code, 0);
  const sub = JSON.parse(sync(w.home, ['threads', '--json'], { agent: 'viewer', env: w.env }).out).threads.find(th => th.agentId !== 'main');
  assert.deepEqual([sub.alive, sub.reach, sub.working], [false, 'ended', 'idle']);
});

test('two threads under one name show as one conversation, the running session\'s', t => {
  const w = setup(t);
  assert.equal(sync(w.home, ['say', 'before dibs knew my session'], { agent: 'web-app', env: w.env }).code, 0);
  assert.equal(sync(w.home, ['say', 'from my session'], { agent: 'web-app', env: { ...w.env, CLAUDE_CODE_SESSION_ID: 'sess-a' } }).code, 0);
  const list = JSON.parse(sync(w.home, ['threads', '--json'], { agent: 'viewer', env: w.env }).out).threads.filter(th => th.to === 'web-app');
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].messages.map(m => m.text), ['before dibs knew my session', 'from my session']);
  assert.equal(list[0].about?.title, 'Safari login button fix', "the live session's thread leads");
});
