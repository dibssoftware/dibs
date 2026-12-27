// What's wrong, in the person's words: one entry per cause, on the page, on Home and through the relay.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HOME, G, MACHINE, sync, bg, port, answers, until, tmp } from './helpers.mjs';
import { detect } from '../src/alerts.mjs';
import { trouble, inPlainWords, pause } from '../src/trouble.mjs';
import { machineHold } from '../src/plain.mjs';
import { loadConfig } from '../src/config.mjs';

const MIN = 6e4, T = 2e12;
fs.writeFileSync(path.join(HOME, 'config.json'), JSON.stringify({ minDisk: '5G', resources: { test: { slots: 1, mem: '1G', cpu: 1 }, heavy: { slots: 9, mem: '1G', cpu: 1, disk: '1G' } } }));
const cfg = { ...loadConfig(), budget: '8G' };
const blank = () => ({ seen: {}, open: {}, resolved: [], dismissed: {}, waits: {}, ended: [], svc: {}, restarts: [], hook: [] });
const lease = (id, o = {}) => ({ id, kind: 'run', res: ['test'], who: 'web-app', pid: 4242, pgid: 4242, cmd: 'npm test', purpose: 'unit tests', start: T - 50 * MIN, mem: G, cpu: 1, ...o });
const waiter = (id, o = {}) => ({ id, kind: 'run', res: ['test'], who: 'api', pid: 999, cmd: 'npm test', purpose: `check ${id}`, mem: G, cpu: 1, enq: T - 15 * MIN, ...o });
const seen = (s, { m = MACHINE, st = blank() } = {}) => trouble(detect({ s: { leases: [], queue: [], ...s }, cfg, hist: [], m, t: T, st }).map(a => ({ since: a.at ?? T, resolvedAt: null, ...a })).filter(a => !a.quiet), T);
// What the agents' version is full of, and the person never has to read.
const JARGON = /swap|exit \d|--\w|\bpid\b|minDisk|maxLoad|priority|urgent|load \d|#\d|dibs (boost|stop|disk)/;

test('many jobs waiting for their turn are one entry, with each job under it, and nobody has to do anything about it', () => {
  const [x, ...more] = seen({ leases: [lease(1)], queue: [waiter(2, { enq: T - 47 * MIN, prio: 'urgent' }), waiter(3), waiter(4, { who: 'ios' })] });
  assert.equal(more.length, 0);
  assert.deepEqual([x.level, x.title, x.line], ['warn', '3 jobs have been waiting a long time', 'The longest, 47 min. They start by themselves when their turn comes.']);
  assert.deepEqual(x.jobs.map(j => `${j.who}: ${j.what}`), ['api: check 2', 'api: check 3', 'ios: check 4']);
  assert.deepEqual(x.ids, ['wait:#2', 'wait:#3', 'wait:#4']);
  const [one] = seen({ leases: [lease(1)], queue: [waiter(2)] });
  assert.deepEqual([one.title, one.line], ['A job has been waiting 15 min', 'It starts by itself when its turn comes.']);
});

test('a full disk is one entry, the jobs it holds back under it', t => {
  const m = { ...MACHINE, diskFree: 4.9 * G }, was = process.env.DIBS_FAKE_MACHINE;
  process.env.DIBS_FAKE_MACHINE = JSON.stringify(m);
  t.after(() => { process.env.DIBS_FAKE_MACHINE = was; });
  const list = seen({ queue: [waiter(2, { res: ['heavy'], disk: G }), waiter(3, { res: ['heavy'], disk: G })] }, { m });
  assert.deepEqual(list.map(x => x.is), ['disk']);
  assert.equal(list[0].title, 'This computer is almost full');
  assert.equal(list[0].line, "4.9 GB left. Free up about 6 GB so your agents' big jobs don't have to wait.");
  assert.equal(list[0].jobs.length, 2);
  assert.deepEqual(list[0].ids, ['disk', 'wait:#2', 'wait:#3'], 'hiding it hides them too');
  // The bar over the list says nothing the list already does.
  const hold = machineHold({ leases: [], queue: [] }, cfg, m);
  assert.match(hold, /more disk is free/);
  assert.equal(pause(hold, list), '');
  assert.equal(pause(hold, []), "New jobs wait until there's more room on the disk.");
  assert.equal(pause('the machine cools down (load 37.5, over maxLoad 10)', []), 'This computer is busy, so new jobs wait until it calms down.');
  assert.equal(pause('memory pressure eases', []), "New jobs wait until there's more memory free.");
  assert.equal(pause('', []), '');
});

test("failed jobs come last, one row an agent, and a pile of them isn't a pile of entries", () => {
  const ended = [1, 2, 3].map(i => ({ kind: 'failed', at: T - i * 10 * MIN, id: i, who: i === 3 ? 'ios' : 'api', cmd: `c${i}`, key: `k${i}`, code: 1, prio: 'high', purpose: `try ${i}`, res: ['test'] }));
  const list = seen({ leases: [lease(9)], queue: [waiter(2)] }, { st: { ...blank(), ended } });
  assert.deepEqual(list.map(x => x.is), ['wait', 'failed']);
  assert.equal(list[1].title, '2 agents have failed jobs');
  assert.deepEqual(list[1].jobs.map(j => [j.who, j.what, j.n]), [['api', 'try 1', 2], ['ios', 'try 3', 1]]);
});

test("alerts an older dibs wrote are still the person's few entries, not one each", () => {
  const old = (id, title) => ({ id, cause: id.split(':')[0], level: 'warn', title, fix: 'x is the one to fix it', who: id.includes('9') ? 'ios' : 'api', since: T - 20 * MIN, resolvedAt: null });
  const list = trouble([{ ...old('disk', 'Free disk is 4.9 GB, and dibs keeps 5.0 GB free, 8.0 GB while the machine swaps'), level: 'urgent' },
    ...Array.from({ length: 87 }, (_, i) => old(`failed:#${i}`, `api's "Try ${i} of the login tests" failed at 05:16 PM (exit 1), and it was high`)), old('wait:#200', 'api\'s "Ship it" has waited 44 min')], T);
  assert.deepEqual(list.map(x => x.title), ['This computer is almost full', 'A job has been waiting 20 min', '2 agents have failed jobs']);
  assert.equal(list[0].line, "Free up some space so your agents' big jobs don't have to wait.");
  assert.equal(list[1].jobs[0].what, 'Ship it');
  assert.match(list[2].jobs[0].what, /^Try \d+ of the login tests$/);
});

test('everything dibs can report has words for the person, with nothing in them only an agent could use', () => {
  const found = [];
  const add = (s, o) => found.push(...seen(s, o));
  add({ leases: [lease(1, { idleSince: T - 40 * MIN })], queue: [waiter(2)] });
  add({}, { st: { ...blank(), svc: Object.fromEntries(['serve', 'worker', 'throttle', 'web', 'relay', 'guard'].map(k => [k, { running: false, exit: 1, what: 'x' }])), restarts: [{ k: 'web', at: T, exit: 1, runs: 1 }], hook: [{ at: T, msg: 'EPERM' }],
    ended: [{ kind: 'lost', at: T, who: 'api', code: 76, why: 'x' }, { kind: 'lost', at: T + 1, who: 'api', code: 77, why: 'x' }, { kind: 'crash', at: T, who: 'api', verb: 'run', code: 1 },
      { kind: 'recovered', at: T, file: '/x/state.json', saved: '/x/s', from: T - MIN, kept: '2 jobs' }, { kind: 'recovered', at: T + 1, file: '/x/later.json', saved: '/x/s' }] } });
  for (const x of found) {
    assert.ok(x.title && x.line, `${x.id} has both`);
    assert.doesNotMatch(`${x.title} ${x.line}`, JARGON, x.id);
    assert.doesNotMatch(x.line, /undefined|null|NaN/, x.id);
  }
  assert.ok(found.length >= 13, `${found.length} kinds`);
  // Every kind the alerts note facts for is said here in its own words, not in the agents'.
  const kinds = [...fs.readFileSync(new URL('../src/alerts.mjs', import.meta.url), 'utf8').matchAll(/facts: \{ is: '(\w+)'/g)].map(m => m[1]).filter(k => k !== 'wait' && k !== 'failed');
  assert.ok(kinds.length >= 14);
  for (const is of kinds) {
    const w = inPlainWords({ title: 'agents words', fix: 'agents fix', who: 'api', facts: { is, what: 'build', from: '3:40 PM', how: 'has run 7 hr', hours: 9, free: G, quiet: MIN, held: MIN, n: 2, pid: 4, name: 'web', behind: 1 } });
    assert.notEqual(w.title, 'agents words', is);
    assert.doesNotMatch(`${w.title} ${w.line}`, /undefined|null|NaN/, is);
  }
  // Another computer's older dibs notes no facts: its own words are all there is.
  assert.deepEqual(inPlainWords({ title: 'Free disk is 2 GB', fix: 'Free disk' }), { title: 'Free disk is 2 GB', line: 'Free disk' });
});

test("the page's board carries the list, and hiding an entry hides all it stands for", async t => {
  const home = tmp(t, 'trouble');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ minDisk: '5G' }));
  const ev = i => JSON.stringify({ kind: 'recovered', at: Date.now() - i * MIN, file: `/x/f${i}.json`, saved: '/x/s' });
  fs.writeFileSync(path.join(home, 'events.jsonl'), `${ev(1)}\n${ev(2)}\n`);
  const low = { env: { DIBS_FAKE_MACHINE: JSON.stringify({ ...MACHINE, diskFree: 2 * G }) } };
  const ids = JSON.parse(sync(home, ['alerts', '--json'], low).out).filter(a => !a.resolvedAt).map(a => a.id);
  assert.equal(ids.length, 3);
  assert.match(sync(home, ['alerts', 'dismiss', ...ids.slice(0, 2)], low).out, /^Dismissed .+ and .+ for a day/);
  assert.equal(JSON.parse(sync(home, ['alerts', '--json'], low).out).filter(a => !a.resolvedAt).length, 1);
});

test('the page gets the list from its own server, and Home says it in the same words', async t => {
  const home = tmp(t, 'troublepage'), p = await port();
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ minDisk: '5G' }));
  bg(t, home, ['web', '--port', String(p)], { env: { DIBS_FAKE_MACHINE: JSON.stringify({ ...MACHINE, diskFree: 2 * G }) } });
  await until(() => answers(p));
  const call = async (at, o = {}) => (await fetch(`http://127.0.0.1:${p}${at}`, o)).json();
  const { token } = await call('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: sync(home, ['pair']).out.split('\n')[0].trim() }) });
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const full = b => b.trouble.find(x => x.is === 'disk');
  const b = await call('/api/board', { headers });
  assert.equal(b.pause, '', 'the list says it already');
  const need = (await call('/api/brief', { headers })).needs.find(n => n.kind === 'disk');
  assert.deepEqual([full(b).title, full(b).line], [need.text, need.detail]);
  assert.match(need.detail, /^2\.0 GB left\. Free up about 8 GB/);
  await call('/api/alerts/dismiss', { method: 'POST', headers, body: JSON.stringify({ ids: full(b).ids }) });
  await until(async () => !full(await call('/api/board', { headers })));
});
