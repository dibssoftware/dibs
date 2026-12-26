// dibs who knows and dibs tell --who-knows: an agent finds the other agent to ask by what it
// needs (a path, or words) instead of a name, from what dibs already knows: the files each
// agent edited (its Claude Code transcript), its leases and runs, its tasks and its session.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmp, sync, bg, until, AGENT } from './helpers.mjs';

const line = x => `${JSON.stringify(x)}\n`;
const MIN = 6e4;

// A pid that was alive a moment ago and isn't now.
const deadPid = () => spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim() * 1;

// A DIBS_HOME with Claude Code sessions and their transcripts. Each agent: { name, session,
// pid, title, branch, edits: [[file, minutes ago]], reads: [...] }.
function setup(t, agents) {
  const home = tmp(t, 'route');
  const sessions = path.join(home, 'sessions');
  fs.mkdirSync(sessions);
  for (const [i, a] of agents.entries()) {
    const pid = a.pid ?? process.pid;
    // Claude Code names each record by its pid; these share the runner's, so any number does.
    fs.writeFileSync(path.join(sessions, `${i + 1}.json`), JSON.stringify({ pid, sessionId: a.session, name: a.name, status: a.status || 'busy' }));
    const dir = path.join(home, 'claude-projects', `-work-${a.name}`);
    fs.mkdirSync(dir, { recursive: true });
    const cwd = `/work/${a.name}`;
    const use = (name, file, ago) => line({ type: 'assistant', timestamp: new Date(Date.now() - ago * MIN).toISOString(), cwd, gitBranch: a.branch || 'main',
      message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', name, input: { file_path: file } }] } });
    fs.writeFileSync(path.join(dir, `${a.session}.jsonl`), [
      line({ type: 'user', cwd, message: { role: 'user', content: a.asked || 'Help with the app.' } }),
      ...(a.title ? [line({ type: 'ai-title', aiTitle: a.title })] : []),
      ...(a.edits || []).map(([f, ago]) => use('Edit', f, ago)),
      ...(a.reads || []).map(([f, ago]) => use('Read', f, ago)),
      line({ type: 'assistant', timestamp: new Date().toISOString(), cwd, gitBranch: a.branch || 'main', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }),
    ].join(''));
  }
  const opts = (o = {}) => ({ ...o, env: { DIBS_SESSIONS: sessions, ...o.env } });
  return { home, opts, dibs: (agent, args, o = {}) => sync(home, args, opts({ agent, ...o })) };
}

test('dibs who knows <path>: the agent that edited files under it, with what and when, and not the one that edited elsewhere', t => {
  const w = setup(t, [
    { name: 'web-app', session: 'sess-web', branch: 'fix-refunds', edits: [['/work/web-app/src/payments/charge.ts', 12]] },
    { name: 'api', session: 'sess-api', edits: [['/work/api/src/users/list.ts', 2]] },
  ]);
  const r = w.dibs('viewer', ['who', 'knows', 'src/payments']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /web-app: edited (?:[A-Za-z]:)?\/work\/web-app\/src\/payments\/charge\.ts 12 min ago, on branch fix-refunds, working/);
  assert.doesNotMatch(r.out, /^ *api:/m, 'an agent that never touched it is not a match');
  assert.match(r.out, /dibs tell --who-knows src\/payments "\.\.\." --wait 5m \(it goes to web-app\)/);

  const j = JSON.parse(w.dibs('viewer', ['who', 'knows', 'charge.ts', '--json']).out);
  assert.deepEqual(j.agents.map(a => a.name), ['web-app'], 'a file name alone finds it too');
  assert.equal(j.agents[0].why[0].kind, 'edited');
});

test('editing beats reading, and an agent that can hear soon beats a stronger match whose session ended', t => {
  const w = setup(t, [
    { name: 'reader', session: 'sess-r', reads: [['/work/reader/src/payments/charge.ts', 1]] },
    { name: 'editor', session: 'sess-e', edits: [['/work/editor/src/payments/charge.ts', 30]] },
    { name: 'gone', session: 'sess-g', pid: deadPid(), edits: [['/work/gone/src/payments/refund.ts', 1], ['/work/gone/src/payments/charge.ts', 2]] },
  ]);
  const j = JSON.parse(w.dibs('viewer', ['who', 'knows', 'src/payments', '--json']).out);
  assert.deepEqual(j.agents.map(a => [a.name, a.reach]), [['editor', 'working'], ['reader', 'working'], ['gone', 'ended']]);
});

test('a listening agent ranks above an equal one that is working, and dibs tell --who-knows sends it the message', async t => {
  const w = setup(t, [
    { name: 'busy', session: 'sess-b', edits: [['/work/busy/src/auth/token.ts', 5]] },
    { name: 'ear', session: 'sess-l', edits: [['/work/ear/src/auth/token.ts', 5]] },
  ]);
  bg(t, w.home, ['listen'], w.opts({ agent: 'ear', env: { CLAUDE_CODE_SESSION_ID: 'sess-l' } }));
  await until(() => /ear: edited .*listening/.test(w.dibs('viewer', ['who', 'knows', 'src/auth']).out));
  assert.match(w.dibs('viewer', ['who', 'knows', 'src/auth']).out, /best first:\n {2}ear: .*\n {2}busy: /);

  const r = w.dibs('viewer', ['tell', '--who-knows', 'src/auth', 'does the token refresh on 401?'], AGENT);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /picked ear: edited .*src\/auth\/token\.ts 5 min ago.*\nqueued for ear: it has it now\./);
  const th = JSON.parse(w.dibs('viewer', ['threads', '--json']).out).threads.find(x => x.to === 'ear');
  const m = th.messages.find(x => x.kind === 'message');
  assert.equal(m.by, 'viewer', "another agent's message never reads as the person's");
  assert.match(m.text, /^does the token refresh on 401\?\n\(dibs tell --who-knows src\/auth picked ear for this: ear edited .*token\.ts 5 min ago\. If you don't know, say so\.\)$/);
});

test('dibs who knows "words": by session title, branch and progress task, and who ran a build lately', t => {
  const w = setup(t, [
    { name: 'shop', session: 'sess-s', title: 'Fix the login page redirect loop' },
    { name: 'mobile', session: 'sess-m', branch: 'ios-widgets' },
    { name: 'other', session: 'sess-o', title: 'Speed up the CSV export' },
  ]);
  let r = w.dibs('viewer', ['who', 'knows', "who's working on the login page?"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /shop: has a session titled "Fix the login page redirect loop"/);
  assert.doesNotMatch(r.out, /other:/);

  assert.equal(w.dibs('mobile', ['run', 'xcode-build', '-m', 'archive the widget build', '--', 'true']).code, 0);
  assert.equal(w.dibs('other', ['progress', 'exporting 2M rows takes 40s; streaming it now', '--task', 'csv-export', '--eta', '1h']).code, 0);
  r = w.dibs('viewer', ['who', 'knows', 'who ran the iOS build last?']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /mobile: ran xcode-build "archive the widget build" just now/);
  assert.match(w.dibs('viewer', ['who', 'knows', 'csv export']).out, /other: .*is on task csv-export: "exporting 2M rows/);
});

test('nobody fits: who knows and tell --who-knows exit 1, and nothing is sent', t => {
  const w = setup(t, [{ name: 'web-app', session: 'sess-web', edits: [['/work/web-app/src/a.ts', 3]] }]);
  const r = w.dibs('viewer', ['who', 'knows', 'src/payments']);
  assert.equal(r.code, 1);
  assert.match(r.err, /nobody here has edited, held, run or posted about src\/payments lately \(exit 1: nothing matched\)/);
  const s = w.dibs('viewer', ['tell', '--who-knows', 'src/payments', 'anyone?'], AGENT);
  assert.equal(s.code, 1);
  assert.match(s.err, /Nothing was sent/);
  assert.ok(!fs.existsSync(path.join(w.home, 'messages.json')) || !/anyone\?/.test(fs.readFileSync(path.join(w.home, 'messages.json'), 'utf8')));
});

test('only an ended session matches: tell --who-knows sends nothing and names it', t => {
  const w = setup(t, [{ name: 'gone', session: 'sess-g', pid: deadPid(), edits: [['/work/gone/src/payments/a.ts', 3]] }]);
  const s = w.dibs('viewer', ['tell', '--who-knows', 'src/payments', 'anyone?'], AGENT);
  assert.equal(s.code, 1, s.out);
  assert.match(s.err, /only agents that aren't running now match src\/payments \(exit 1: nothing matched\): gone: edited .*a\.ts 3 min ago, on branch main, its session has ended\. Nothing was sent\./);
});

test('the asker never finds itself, and a file lease held now counts most', t => {
  const w = setup(t, [
    { name: 'asker', session: 'sess-a', edits: [['/work/asker/src/db/schema.sql', 1]] },
    { name: 'holder', session: 'sess-h' },
  ]);
  const cwd = tmp(t, 'proj');
  assert.equal(w.dibs('holder', ['hold', 'files:src/db/**', '--for', '10m', '-m', 'migrating in this test'], { cwd }).code, 0);
  const r = w.dibs('asker', ['who', 'knows', 'src/db'], { cwd });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /best first:\n {2}holder: holds \S*\/src\/db\/\*\* now/);
  assert.doesNotMatch(r.out, /asker:/);
});
