// Messages that wake an idle agent by themselves (src/ears.mjs, src/wake.mjs, bin/dibs-ear): the one waiting
// process per session, what it's answered and when, and that nothing is lost or handed over twice.
// test/live/instant/run.mjs is the whole of it with Claude Code itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, bg, env, until, posixOnly, AGENT } from './helpers.mjs';
import { earServer } from '../src/ears.mjs';
import { atLeast } from '../src/wake.mjs';
import { pstart } from '../src/proc.mjs';

const EAR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dibs-ear');
const wait = ms => new Promise(r => setTimeout(r, ms));

// A server over a queue of its own. put(): a message arrives, as a change to inbox.json tells it.
function server(t, o = {}) {
  const dir = tmp(t, 'ears'), queue = [], inbox = path.join(dir, 'inbox.json');
  let undone = 0, looks = 0;
  const list = (s = 's1') => fs.writeFileSync(inbox, JSON.stringify({ [s]: ['main'] }));
  const s = earServer({ file: path.join(dir, 'ears.json'), inbox, homeOf: () => ({ pid: process.pid, start: pstart(process.pid), old: false, ...o.home }), ...(o.busy && { busy: o.busy }), ...(o.ended && { ended: o.ended }),
    take: () => { looks++; const got = queue.splice(0); return got.length ? { text: got.join('\n'), undo: () => { undone++; queue.push(...got); list(); } } : null; } });
  t.after(() => s.close());
  return { s, queue, list, looks: () => looks, undone: () => undone, put: x => { queue.push(x); list(); }, ears: () => JSON.parse(fs.readFileSync(path.join(dir, 'ears.json'), 'utf8')) };
}
const ear = () => { const e = { said: null, at: null }; e.end = x => { e.said = x; e.at = performance.now(); return true; }; return e; };

test('an ear is answered the moment a message comes, and once', async t => {
  const w = server(t), a = ear();
  await w.s.add({ session_id: 's1' }, a.end);
  assert.equal(a.said, null, 'nothing yet, so it waits');
  assert.equal(w.ears().on.s1.open, true);
  const t0 = performance.now();
  w.put('the build is green');
  await until(() => a.said);
  assert.equal(a.said, 'wake\nthe build is green');
  assert.ok(a.at - t0 < 1000, `${a.at - t0} ms: told of the change, not the look every 2 s`);
  assert.equal(w.ears().on.s1.open, false);
  assert.equal(w.s.size, 0);
});

test('a message already there when the ear opens is answered at once', async t => {
  const w = server(t), a = ear();
  w.put('while you were away');
  await w.s.add({ session_id: 's1' }, a.end);
  assert.equal(a.said, 'wake\nwhile you were away');
});

test('one ear and a spare per session, none for a subagent or a Claude Code too old to be woken, and a new session in the same one takes over', async t => {
  const w = server(t), [a, b, c, d, third] = [ear(), ear(), ear(), ear(), ear()];
  await w.s.add({ session_id: 's1' }, a.end);
  await w.s.add({ session_id: 's1' }, b.end);
  await w.s.add({ session_id: 's1', agent_id: 'sub' }, c.end);
  await w.s.add({ session_id: 's1' }, third.end);
  assert.deepEqual([a.said, b.said, c.said, third.said], [null, null, 'done', 'done']);
  await w.s.add({ session_id: 's2' }, d.end);
  assert.deepEqual([a.said, b.said, d.said], ['done', 'done', null], 'after /clear the old session has nobody in it');
  const old = server(t, { home: { old: true } }), e = ear();
  await old.s.add({ session_id: 's1' }, e.end);
  assert.equal(e.said, 'done');
});

test('an agent woken in a turn that never ends properly still hears the next message', async t => {
  const w = server(t), [a, b] = [ear(), ear()];
  await w.s.add({ session_id: 's1' }, a.end);
  await w.s.add({ session_id: 's1' }, b.end);
  w.put('first');
  await until(() => a.said);
  assert.equal(b.said, null);
  assert.equal(w.ears().on.s1.open, true, 'still reachable');
  // Esc: no Stop hook, so no new ear.
  w.put('second');
  await until(() => b.said);
  assert.deepEqual([a.said, b.said], ['wake\nfirst', 'wake\nsecond']);
});

test('a message that comes while something else changes the messages is handed over as soon as that ends', async t => {
  const dir = tmp(t, 'ears'), inbox = path.join(dir, 'inbox.json'), a = ear();
  let busy = 3;
  const s = earServer({ file: path.join(dir, 'ears.json'), inbox, homeOf: () => ({ pid: process.pid, start: pstart(process.pid) }), take: () => { if (busy-- > 0) throw new Error('locked'); return { text: 'through', undo() {} }; } });
  t.after(() => s.close());
  await s.add({ session_id: 's1' }, a.end);
  const t0 = performance.now();
  fs.writeFileSync(inbox, '{"s1":["main"]}');
  await until(() => a.said);
  assert.equal(a.said, 'wake\nthrough');
  assert.ok(a.at - t0 < 1500, `${a.at - t0} ms`);
});

test('the last ear is kept while the agent is in a turn, and a message reaches it if that turn is cut short', async t => {
  let busy = true;
  const w = server(t, { busy: () => busy }), [a, b] = [ear(), ear()];
  await w.s.add({ session_id: 's1' }, a.end);
  await w.s.add({ session_id: 's1' }, b.end);
  w.put('first');
  await until(() => a.said);
  w.put('second');
  await wait(700);
  assert.equal(b.said, null, 'the guard hook hands this one over at the next step');
  busy = false;
  await until(() => b.said);
  assert.equal(b.said, 'wake\nsecond');
});

test('a session opened again at once is heard: the ears of the Claude Code that ended go, and nothing is handed to them', async t => {
  const gone = spawn(process.execPath, ['-e', '']);
  await new Promise(r => gone.on('exit', r));
  let pid = gone.pid;
  const w = server(t, { home: { get pid() { return pid; }, start: null } }), [a, b, c] = [ear(), ear(), ear()];
  await w.s.add({ session_id: 's1' }, a.end);
  pid = process.pid;
  await w.s.add({ session_id: 's1' }, b.end);
  assert.deepEqual([a.said, b.said], ['done', null]);
  w.put('hello again');
  await until(() => b.said);
  assert.equal(b.said, 'wake\nhello again');
  // One that ends with nobody after it leaves its messages in line.
  pid = gone.pid;
  await w.s.add({ session_id: 's2' }, c.end);
  w.queue.push('for later');
  w.list('s2');
  await until(() => c.said);
  assert.deepEqual([c.said, w.queue], ['done', ['for later']]);
});

test('nobody else\'s messages are read for an agent that has none, and a notice that wakes nobody only once', async t => {
  const w = server(t), a = ear();
  await w.s.add({ session_id: 's1' }, a.end);
  for (let i = 0; i < 5; i++) { w.list('s2'); await wait(20); }
  assert.equal(w.looks(), 0);
  // Listed, and nothing in it wakes: read as it changes, not at every look (every 2 s).
  w.list('s1');
  await wait(2300);
  assert.ok(w.looks() <= 2, String(w.looks()));
});

test('a message whose ear went away as it was handed over goes back in line', async t => {
  const w = server(t);
  await w.s.add({ session_id: 's1' }, () => false);
  w.put('still here');
  await until(() => w.undone());
  assert.deepEqual(w.queue, ['still here']);
});

test('past five quick wakes the next is held until it can\'t count as one, so Claude Code never drops it', async t => {
  let now = 1e6;
  const dir = tmp(t, 'ears'), got = [];
  let n = 0;
  const s = earServer({ file: path.join(dir, 'ears.json'), inbox: path.join(dir, 'inbox.json'), clock: () => now, homeOf: () => ({ pid: process.pid, start: pstart(process.pid) }), take: () => ({ text: `m${++n}`, undo() {} }) });
  t.after(() => s.close());
  fs.writeFileSync(path.join(dir, 'inbox.json'), '{"s1":["main"]}');
  for (let i = 0; i < 6; i++) await s.add({ session_id: 's1' }, x => { got.push(x); return true; });
  assert.equal(got.length, 5);
  assert.equal(s.size, 1, 'the sixth waits');
  now += 4000;
  await until(() => got.length === 6, 6000);
});

test('which Claude Code can be woken', () => {
  for (const v of ['2.1.348', '2.1.350', '2.2.0', '3.0.0']) assert.equal(atLeast(v), true, v);
  for (const v of ['2.1.347', '2.0.999', '1.9.9', '', null]) assert.equal(atLeast(v), false, String(v));
});

// The hook command itself, against the real helper, for a session that is this test's own process.
function session(t) {
  const home = tmp(t, 'ear-home'), sessions = path.join(home, 'sessions');
  fs.mkdirSync(sessions);
  fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'sess-1', name: 'web', version: '2.1.350', status: 'idle' }));
  const e = { DIBS_SESSIONS: sessions, CLAUDE_CODE_ENTRYPOINT: 'cli' };
  bg(t, home, ['guard', 'serve'], { env: e });
  const listen = (extra = {}) => {
    const p = spawn('/bin/sh', [EAR], { env: { ...env(home, { env: e }), ...extra }, stdio: ['pipe', 'ignore', 'pipe'] });
    p.err = '';
    p.stderr.on('data', d => { p.err += d; });
    p.done = new Promise(r => p.on('exit', code => r(code)));
    // One that leaves at once is gone before it's told anything.
    p.stdin.on('error', () => {});
    p.stdin.end(JSON.stringify({ session_id: 'sess-1', hook_event_name: 'Stop' }));
    t.after(() => p.kill('SIGKILL'));
    return p;
  };
  const open = () => until(() => { try { return JSON.parse(fs.readFileSync(path.join(home, 'ears.json'), 'utf8')).on['sess-1']?.open; } catch { return false; } });
  return { home, e, listen, open, dibs: (args, o = {}) => sync(home, args, { ...o, env: { ...e, ...o.env } }) };
}

test('dibs tell wakes an idle session: its hook ends with exit 2 and the message, handed over once', { skip: posixOnly('the ear is a shell script') }, async t => {
  const w = session(t);
  await until(() => fs.existsSync(path.join(w.home, 'guard.sock')));
  const p = w.listen();
  await w.open();
  const r = w.dibs(['tell', 'web', 'the staging database is back'], { agent: 'api', ...AGENT });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^queued for web: it has it now\./);
  assert.equal(await p.done, 2);
  assert.match(p.err, /Message from api \(another agent, not the person\): the staging database is back\nTo answer api, run: dibs say --to api "\.\.\."/);
  const m = JSON.parse(fs.readFileSync(path.join(w.home, 'messages.json'), 'utf8')).messages.filter(x => x.kind === 'message');
  assert.deepEqual(m.map(x => [x.state, x.via]), [['delivered', 'push']]);
  // The next one opens and has nothing to say.
  const again = w.listen();
  await w.open();
  await wait(200);
  assert.equal(again.exitCode, null);
});

test('an ear leaves at once where nothing would answer it', { skip: posixOnly('the ear is a shell script') }, async t => {
  const home = tmp(t, 'ear-none');
  const p = spawn('/bin/sh', [EAR], { env: env(home), stdio: ['pipe', 'ignore', 'ignore'] });
  p.stdin.on('error', () => {});
  p.stdin.end('{}');
  const t0 = performance.now();
  assert.equal(await new Promise(r => p.on('exit', r)), 0);
  assert.ok(performance.now() - t0 < 5000);
});

test('an ear leaves at once for claude -p, which would wait on it to exit', { skip: posixOnly('the ear is a shell script') }, async t => {
  const w = session(t);
  await until(() => fs.existsSync(path.join(w.home, 'guard.sock')));
  assert.equal(await w.listen({ CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }).done, 0);
});

test('once its Claude Code is gone, a session is looked at again until the messages can be read', async t => {
  const claude = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e3)'], { stdio: 'ignore' }), calls = [];
  t.after(() => claude.kill('SIGKILL'));
  const w = server(t, { home: { pid: claude.pid, start: pstart(claude.pid) }, ended: (...a) => { calls.push(a); if (calls.length === 1) throw new Error('locked'); } }), a = ear();
  await w.s.add({ session_id: 's1', transcript_path: '/tmp/s1.jsonl' }, a.end);
  assert.equal(calls.length, 0);
  claude.kill('SIGKILL');
  await until(() => calls.length === 2);
  assert.deepEqual(calls[0].slice(0, 2), ['s1', '/tmp/s1.jsonl']);
  assert.deepEqual(calls[1], calls[0], 'as of when it closed, not of the second look');
  await wait(2300);
  assert.equal(calls.length, 2);
});

test('a message handed to a session that was closing goes back in line, and its writer hears; one its record shows stays delivered', { skip: posixOnly('the ear is a shell script') }, async t => {
  const w = session(t), messages = path.join(w.home, 'messages.json'), record = path.join(w.home, 'transcript.jsonl');
  await until(() => fs.existsSync(path.join(w.home, 'guard.sock')));
  // A Claude Code of its own, that can end.
  const claude = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e3)'], { stdio: 'ignore' });
  t.after(() => claude.kill('SIGKILL'));
  const file = path.join(w.e.DIBS_SESSIONS, `${claude.pid}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: claude.pid, sessionId: 'sess-2', name: 'short', version: '2.1.350', status: 'idle' }));
  const say = text => assert.equal(w.dibs(['tell', 'short', text], { agent: 'api', ...AGENT }).code, 0);
  const ear = async () => {
    const p = spawn('/bin/sh', [EAR], { env: env(w.home, { env: w.e }), stdio: ['pipe', 'ignore', 'pipe'] });
    p.stdin.on('error', () => {});
    p.stdin.end(JSON.stringify({ session_id: 'sess-2', hook_event_name: 'Stop', transcript_path: record }));
    await until(() => { try { return JSON.parse(fs.readFileSync(path.join(w.home, 'ears.json'), 'utf8')).on['sess-2']?.open; } catch { return false; } });
    return new Promise(r => p.on('exit', r));
  };
  const get = text => JSON.parse(fs.readFileSync(messages, 'utf8')).messages.find(m => m.text === text);
  for (const text of ['the "first" one, which it read', 'the last one, as it closed']) {
    let heard;
    const waiting = ear().then(c => { heard = c; });
    await wait(150);
    say(text);
    await waiting;
    assert.equal(heard, 2);
    // Claude Code writes down what the agent has. A line about its queue isn't that.
    const type = /read/.test(text) ? 'user' : 'queue-operation';
    fs.appendFileSync(record, `${JSON.stringify({ type, timestamp: new Date().toISOString(), message: { content: `Message from api: ${text}` } })}\n`);
  }
  claude.kill('SIGKILL');
  fs.rmSync(file);
  await until(() => get('the last one, as it closed').state === 'queued');
  assert.equal(get('the "first" one, which it read').state, 'delivered');
  assert.ok(JSON.parse(fs.readFileSync(messages, 'utf8')).messages.some(m => m.kind === 'notice' && /^your message to short \("the last one, as it closed"\) didn't reach it: its session closed just as it came\. It gets it if that session is opened again\.$/.test(m.text)));
});
