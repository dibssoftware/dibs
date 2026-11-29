// The documented --json layout (docs/json.md): every field the page names is in
// the real output of the command it names, so the page can't drift from the code.
// A section the page adds without a way to get its output here fails too.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, bg, until, board, posixOnly } from './helpers.mjs';

const DOC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'json.md');

// { heading: [{ path, type }] }, from each "## " section's table rows that start with a `field`.
function documented() {
  const out = {};
  let at = null;
  for (const line of fs.readFileSync(DOC, 'utf8').split('\n')) {
    const h = line.match(/^## (.+)$/);
    if (h) { at = h[1].replace(/`/g, ''); out[at] = []; continue; }
    const row = line.match(/^\| `([^`]+)` \| ([^|]+) \|/);
    if (row && at) out[at].push({ path: row[1], type: row[2].trim() });
  }
  return out;
}

// Every value at a path like jobs[].rank[].reason or resources{}.busyMs. A [] or {} with
// nothing in it fails: a check over no elements would pass with any field missing.
function at(x, p, where) {
  let vals = [x];
  for (const seg of p.split('.')) {
    const [, key, many] = seg.match(/^([^[{]+)(\[\]|\{\})?$/);
    vals = vals.flatMap(v => {
      assert.ok(v && typeof v === 'object', `${where}: ${p}: ${key}'s parent isn't an object`);
      assert.ok(key in v, `${where}: ${p} is documented but missing from the output`);
      if (!many) return [v[key]];
      const inner = many === '[]' ? v[key] : Object.values(v[key] || {});
      assert.ok(Array.isArray(inner) && inner.length, `${where}: ${p}: ${key} is empty here, so its fields went unchecked`);
      return inner;
    });
  }
  return vals;
}

test('every field docs/json.md documents is in the real output, with schema 1', async t => {
  const h = tmp(t);
  const doc = documented();
  const jobFields = doc['A job'].map(f => f.path);
  assert.ok(jobFields.includes('state') && jobFields.length > 20, 'the page documents a job');

  // A job that ended, with its end as JSON (DIBS_JSON=1).
  const ended = sync(h, ['run', 'test', '-m', 'a run that fails on purpose', '--', 'node', '-e', 'process.exit(3)'], { agent: 'builder', env: { DIBS_JSON: '1' } });
  assert.equal(ended.code, 3, ended.err);
  const endLine = ended.err.trim().split('\n').at(-1);
  // A hold on sim, and a run waiting behind it (high, so its place in line has a reason).
  assert.equal(sync(h, ['hold', 'sim', '--for', '10m', '-m', 'check the onboarding screens by hand'], { agent: 'holder' }).code, 0);
  bg(t, h, ['run', 'sim', '--wait', '-p', 'high', '-m', 'screenshots once the simulator is free', '--', 'node', '-e', '0'], { agent: 'waiter' });
  await until(() => board(h).jobs.some(j => j.state === 'waiting' && j.agent === 'waiter'));
  // A question and a note, for the person's lists.
  const asked = sync(h, ['question', 'Ship build 12 to testers now?', '--options', 'yes,no', '--recommend', 'yes', '-m', 'it looks ready', '--one-way', 'testers get it at once'], { agent: 'asker' });
  assert.equal(asked.code, 0, asked.err);
  assert.equal(sync(h, ['say', 'looked at the login page'], { agent: 'asker' }).code, 0);

  // Who fills the disk needs a session's scratch folder, named the way Claude Code names it.
  const disk = { env: {} };
  if (!posixOnly('x')) {
    const base = tmp(t, 'claudetmp');
    const sessions = path.join(base, 'sessions');
    fs.mkdirSync(sessions);
    const scratch = path.join(base, `claude-${process.getuid?.() ?? 0}`, '-Users-x', 'sess-json');
    fs.mkdirSync(scratch, { recursive: true });
    fs.writeFileSync(path.join(scratch, 'big'), Buffer.alloc(50 * 1024, 1));
    const p = spawn('sleep', ['120'], { stdio: 'ignore' });
    t.after(() => p.kill('SIGKILL'));
    fs.writeFileSync(path.join(sessions, `${p.pid}.json`), JSON.stringify({ pid: p.pid, sessionId: 'sess-json', name: 'filler' }));
    // 100 KB stands for a gigabyte, so 50 KB is a row worth showing.
    disk.env = { DIBS_CLAUDE_TMP: base, DIBS_SESSIONS: sessions, DIBS_DISK_GB: String(100 * 1024) };
  }

  const read = (args, opts = {}) => {
    const r = sync(h, args, opts);
    try { return JSON.parse(r.out); } catch { throw new Error(`dibs ${args.join(' ')} printed no JSON (exit ${r.code}): ${r.err}`); }
  };
  const outputs = {
    'dibs --json': () => read(['--json']),
    'dibs why --json': () => read(['why', '--json'], { agent: 'waiter' }),
    'dibs mine --json': () => read(['mine', '--json'], { agent: 'waiter' }),
    'dibs jobs --json': () => read(['jobs', '--json']),
    'dibs run --json': () => JSON.parse(endLine),
    'dibs questions --json': () => read(['questions', '--json']),
    'dibs threads --json': () => read(['threads', '--json']),
    'dibs disk --json': () => (posixOnly('x') ? null : read(['disk', '--json'], disk)),
    'dibs history --json': () => read(['history', '--json']),
  };
  for (const [heading, fields] of Object.entries(doc)) {
    if (heading === 'A job' || !fields.length) continue;
    assert.ok(outputs[heading], `docs/json.md has a section "${heading}" this test doesn't read: add it to outputs`);
    const x = outputs[heading]();
    if (!x) continue;   // disk on Windows, where there's no claude-<uid> folder
    assert.equal(x.schema, 1, `${heading} says schema 1`);
    for (const f of fields) {
      const vals = at(x, f.path, heading);
      if (!/\bjob\b/.test(f.type)) continue;
      // A field of type job (or array of job) carries every field of a job.
      for (const v of f.type.startsWith('array') ? vals.flat() : vals) for (const k of jobFields) assert.ok(k in v, `${heading}: ${f.path} has a job without ${k}`);
    }
  }

  // The states agents branch on, as the jobs list reports them.
  const states = read(['jobs', '--json']).jobs.map(j => `${j.agent} ${j.state} ${j.kind}${j.exitCode != null ? ` ${j.exitCode}` : ''}`);
  for (const s of ['holder running hold', 'waiter waiting run', 'builder done run 3']) assert.ok(states.includes(s), `${s} in ${states.join('; ')}`);
  const mine = read(['mine', '--json'], { agent: 'waiter' });
  assert.equal(mine.jobs[0].what, 'screenshots once the simulator is free');
  assert.equal(mine.jobs[0].blockedBy, 'slot');
  assert.ok(mine.held && mine.waiting.length === 1, 'the older keys are still there');
});

test('dibs help json prints the documented layout', t => {
  const r = sync(tmp(t), ['help', 'json']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trimEnd(), fs.readFileSync(DOC, 'utf8').trimEnd());
});
