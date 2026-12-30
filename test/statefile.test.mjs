// State files that survive being broken (src/durable.mjs): a file cut short, emptied by a power
// cut or garbled comes back from its last good copy under its lock instead of starting empty,
// the alerts say what came back and what was lost, a full disk mid-repair changes nothing, a
// broken config.json no longer stops every command, a cut-short log line hides only itself,
// and dibs doctor checks and repairs on purpose, on the record.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp, sync, bg, until, board, flat, AGENT } from './helpers.mjs';
import { acquire } from '../src/lock.mjs';

const MSG = ['-m', 'check how dibs survives a broken state file'];
const alerts = h => JSON.parse(sync(h, ['alerts', '--json']).out);
const recovered = h => alerts(h).filter(a => a.id.startsWith('recovered:') && !a.resolvedAt);
const corrupt = (h, name) => fs.readdirSync(h).filter(n => n.startsWith(`${name}.corrupt-`));
const cut = file => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(0, 40));

// Holds res until released, so there's a lease in the state worth keeping.
async function holder(t, h, res = 't') {
  const gate = path.join(h, `gate-${res}`);
  const p = bg(t, h, [...MSG, res, '--', 'sh', '-c', `while [ ! -e '${gate}' ]; do sleep 0.05; done`], { agent: 'a' });
  await until(() => board(h).held.some(l => l.pid === p.pid));
  // One more change, so the copy kept of the version before it has the lease too.
  assert.equal(sync(h, [...MSG, 'other', '--', 'true']).code, 0);
  p.release = () => fs.writeFileSync(gate, '');
  return p;
}

for (const [how, breakIt] of [['cut short mid-write', cut], ['left empty, as a power cut leaves a file renamed before it reached the disk', f => fs.writeFileSync(f, '')],
  ['garbled', f => fs.writeFileSync(f, Buffer.alloc(300))]]) {
  test(`a state file ${how}: its last good copy comes back, the lease in it still holds, and the alerts say so`, async t => {
    const h = tmp(t);
    const a = await holder(t, h);
    // Under the lock, as no writer is between its read and its write then: the holder's own dibs measures it every few
    // seconds, and once wrote the whole state over the broken file before anyone saw it (Windows CI, 2026-12-30).
    const lock = acquire(path.join(h, 'lock'));
    try { breakIt(path.join(h, 'state.json')); } finally { lock.release(); }

    // Started fresh, the state would have forgotten the lease, and this would run at once.
    const r = sync(h, [...MSG, 't', '--', 'true'], { agent: 'b', env: { DIBS_MAX_WAIT: '1s' } });
    assert.equal(r.code, 75, r.err);
    assert.ok(board(h).held.some(l => l.pid === a.pid), 'the lease came back');
    assert.equal(corrupt(h, 'state.json').length, 1, 'the broken file is kept once');

    const [x] = recovered(h);
    assert.ok(x, 'an alert says what happened');
    assert.match(flat(x.title), /state\.json was broken at .*, and dibs put back its copy from .* \(\d+ leases, \d+ queue\): whatever changed after that is lost/);
    assert.match(flat(x.fix), /The broken file is kept at .*state\.json\.corrupt-\d+/);
    a.release();
    assert.equal(await a.done, 0);
  });
}

test('read without the lock (the page, the phone), a broken state file shows its last good copy and nothing is written', async () => {
  const { HOME } = await import('./helpers.mjs');
  const { peek } = await import('../src/state.mjs');
  const state = path.join(HOME, 'state.json');
  const lease = { id: 7, res: ['t'], who: 'a', kind: 'run', pid: process.pid, start: Date.now() };
  fs.writeFileSync(`${state}.bak`, JSON.stringify({ seq: 7, leases: [lease], queue: [] }));
  fs.writeFileSync(state, '{"seq": 7, "lea');
  try {
    assert.deepEqual(peek().leases.map(l => l.id), [7]);
    assert.equal(fs.readFileSync(state, 'utf8'), '{"seq": 7, "lea', 'left for the next holder of the lock to put right');
    assert.deepEqual(fs.readdirSync(HOME).filter(n => n.includes('corrupt')), []);
  } finally { for (const f of [state, `${state}.bak`]) fs.rmSync(f, { force: true }); }
});

test('a broken decisions file comes back from its last good copy: one change is lost, not every decision', t => {
  const h = tmp(t);
  for (const d of ['use Postgres 16 for staging', 'ship the web app on Fridays only', 'keep the old API for a month'])
    assert.equal(sync(h, ['decide', d, '-m', 'agreed with the team'], AGENT).code, 0);
  fs.writeFileSync(path.join(h, 'decisions.json'), '{"seq": 3, "decisions": [{"id": 1, "te');
  const list = () => JSON.parse(sync(h, ['decisions', '--json']).out).decisions.map(d => d.text).sort();

  // Read without the lock, the copy shows; nobody sees an empty list in between.
  assert.deepEqual(list(), ['ship the web app on Fridays only', 'use Postgres 16 for staging']);
  assert.equal(sync(h, ['decide', 'tag every release', '-m', 'so rollbacks are easy'], AGENT).code, 0);
  assert.deepEqual(list(), ['ship the web app on Fridays only', 'tag every release', 'use Postgres 16 for staging']);
  assert.equal(corrupt(h, 'decisions.json').length, 1);
  assert.match(recovered(h)[0].title, /decisions\.json was broken .* \(2 decisions\)/);
});

test('a full disk while putting a broken state file right: nothing changes, nothing piles up, and the repair happens once there is room', async t => {
  const h = tmp(t), full = path.join(h, 'full');
  const a = await holder(t, h);
  cut(path.join(h, 'state.json'));
  const broken = fs.readFileSync(path.join(h, 'state.json'), 'utf8');
  fs.writeFileSync(full, 'state');
  for (let i = 0; i < 2; i++) assert.equal(sync(h, ['release'], { env: { DIBS_FAKE_ENOSPC: full, DIBS_MAX_WAIT: '0s' } }).code, 74);
  assert.equal(fs.readFileSync(path.join(h, 'state.json'), 'utf8'), broken, 'the file is as it was');
  assert.deepEqual(corrupt(h, 'state.json'), [], 'no copy kept per try');

  fs.rmSync(full);
  assert.ok(board(h).held.some(l => l.pid === a.pid), 'with room, the copy comes back with the lease');
  assert.equal(corrupt(h, 'state.json').length, 1);
  a.release();
  assert.equal(await a.done, 0);
});

test('a broken config.json no longer stops every command: dibs runs on its last good copy, says so, and the alert closes once it is fixed', t => {
  const h = tmp(t), cfg = path.join(h, 'config.json');
  assert.equal(sync(h, ['pace', 'quiet']).code, 0);
  const good = fs.readFileSync(cfg, 'utf8');
  fs.writeFileSync(cfg, good.replace('"pace": "quiet"', '"pace": "max",,'));

  const r = sync(h, ['pace', '--json']);
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).pace, 'quiet', 'the last good copy');
  assert.match(flat(r.err), /config\.json isn't valid JSON \(.*\), so dibs is using the copy from .* until it's fixed/);
  assert.equal(fs.readFileSync(cfg, 'utf8').includes(',,'), true, "the person's file is left as they wrote it");
  assert.match(recovered(h)[0]?.title || '', /config\.json isn't valid JSON since/);

  fs.writeFileSync(cfg, good);
  assert.doesNotMatch(sync(h, ['pace', '--json']).err, /valid JSON/);
  assert.deepEqual(recovered(h), []);
});

test('a log line cut short, and the next one appended onto it, hide only the broken one', t => {
  const h = tmp(t);
  const line = text => JSON.stringify({ at: 1, who: 'a', text });
  fs.writeFileSync(path.join(h, 'requests.jsonl'), `${line('first')}\n${line('second').slice(0, 20)}${line('third')}\n${line('fourth')}\n`);
  const list = JSON.parse(sync(h, ['requests', '--json']).out).map(r => r.text);
  assert.deepEqual(list, ['first', 'third', 'fourth']);
});

test('dibs doctor: --check finds a broken file and a dead lease without changing them; a run repairs both, on the record', t => {
  const h = tmp(t), state = path.join(h, 'state.json');
  assert.equal(sync(h, [...MSG, 't', '--', 'true']).code, 0);
  assert.equal(sync(h, ['decide', 'use Postgres 16 for staging', '-m', 'agreed with the team'], AGENT).code, 0);
  assert.equal(sync(h, ['decide', 'tag every release', '-m', 'so rollbacks are easy'], AGENT).code, 0);
  fs.writeFileSync(path.join(h, 'decisions.json'), '{"seq": 2, "deci');
  // A lease whose process is gone: a pid that can't be running.
  const s = JSON.parse(fs.readFileSync(state, 'utf8'));
  s.leases.push({ id: 900, res: ['t'], who: 'ghost', kind: 'run', pid: 999999, pstart: 'Mon Jan  1 00:00:00 2024', start: Date.now() });
  fs.writeFileSync(state, JSON.stringify(s, null, 1));

  const c = sync(h, ['doctor', '--check']);
  assert.equal(c.code, 1, c.out + c.err);
  assert.match(c.out, /needs fixing: decisions\.json doesn't parse; its copy from .* can be put back/);
  assert.match(c.out, /needs fixing: lease #900 \(ghost, t\) belongs to a process that ended/);
  assert.match(fs.readFileSync(path.join(h, 'decisions.json'), 'utf8'), /"deci$/, '--check changes nothing');

  const r = sync(h, ['doctor'], AGENT);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /fixed: decisions\.json didn't parse: put back its copy from .* \(1 decisions\); the broken file is kept at/);
  assert.match(r.out, /fixed: dropped lease #900 \(ghost, t\): its process had ended/);
  assert.match(r.out, /fixed: job numbers start after #900 again/);
  const ev = fs.readFileSync(path.join(h, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  assert.ok(ev.some(e => e.kind === 'override' && e.act === 'doctor' && e.by === 'tester' && e.byAgent), 'the run is on record, naming the agent');

  const again = sync(h, ['doctor', '--check']);
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /every state file .* parses/);
});
