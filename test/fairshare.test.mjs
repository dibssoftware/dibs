// Fair share between sessions: one holding more than its share of a resource or of
// memory while another session waits goes behind it, never by pausing anything.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, bg, until, board, flat, MACHINE } from './helpers.mjs';

const config = (h, c) => fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify({ cores: 32, ...c }));
const M = ['-m', 'solve the next batch of hands'];

// A job that runs until the test opens its gate, or the test ends: its folder goes then, and a scheduled job is
// nobody's child to end with it (one was left running after every suite until 2026-12-25).
function gated(t, h, name) {
  const gate = path.join(h, `gate-${name}`), ran = path.join(h, `ran-${name}`);
  t.after(() => { try { fs.writeFileSync(gate, ''); } catch {} });
  return { cmd: ['sh', '-c', `touch '${ran}'; while [ ! -e '${gate}' ] && [ -d '${h}' ]; do sleep 0.05; done`], open: () => fs.writeFileSync(gate, ''), ran: () => fs.existsSync(ran) };
}

test('a session holding every heavy slot goes behind another session waiting for one, and dibs why says so', async t => {
  const h = tmp(t);
  config(h, { budget: '64G', resources: { heavy: { slots: 3, mem: '0.1G', cpu: 1 } } });
  const solvers = ['a', 'b', 'c'].map(n => gated(t, h, n));
  for (const s of solvers) bg(t, h, ['run', 'heavy', ...M, '--', ...s.cmd], { agent: 'solver' });
  await until(() => board(h).held.length === 3);
  // The same session's fourth job gets in line first, then another session's.
  const fourth = gated(t, h, 'd');
  bg(t, h, ['run', 'heavy', '--wait', ...M, '--', ...fourth.cmd], { agent: 'solver' });
  await until(() => board(h).waiting.length === 1);
  const other = gated(t, h, 'web');
  bg(t, h, ['run', 'heavy', '--wait', '-m', 'nightly browser checks', '--', ...other.cmd], { agent: 'web' });
  await until(() => board(h).waiting.length === 2);
  assert.deepEqual(board(h).waiting.map(q => q.who), ['web', 'solver'], 'the session over its share goes behind');

  const why = flat(sync(h, ['why'], { agent: 'web' }).out);
  assert.match(why, /Waiting: session solver has 3 of 3 heavy turns and 0\.3 ?GB; you're next when one ends\./);
  const theirs = flat(sync(h, ['why'], { agent: 'solver' }).out);
  assert.match(theirs, /Moved back because this agent's session has 3 of 3 heavy turns and 0\.3 ?GB, more than its share while other sessions wait/);

  solvers[0].open();
  await until(() => other.ran());
  assert.ok(!fourth.ran(), "the over-share session's next job waited");
  assert.equal(board(h).held.filter(l => l.who === 'solver').length, 2, 'nothing of its was paused or stopped');
});

test('with nobody else waiting, a session goes past its share', async t => {
  const h = tmp(t);
  config(h, { budget: '64G', resources: { heavy: { slots: 4, mem: '0.1G', cpu: 1 } } });
  const web = gated(t, h, 'web');
  bg(t, h, ['run', 'heavy', '-m', 'nightly browser checks', '--', ...web.cmd], { agent: 'web' });
  for (const n of ['a', 'b', 'c']) bg(t, h, ['run', 'heavy', ...M, '--', ...gated(t, h, n).cmd], { agent: 'solver' });
  await until(() => board(h).held.length === 4);
  assert.equal(board(h).held.filter(l => l.who === 'solver').length, 3);
});

test('a session over its share of memory leaves the memory to another session waiting for it', async t => {
  const h = tmp(t);
  // 4 GB free of 16: under what starting in the gap between the solvers' bookings and their measured
  // use needs (the job plus 3 GB to spare), so nothing starts there before the line forms (Windows CI
  // measured them first), and enough for web once a solver ends.
  const tight = { env: { DIBS_FAKE_MACHINE: JSON.stringify({ ...MACHINE, memFree: 25 }) } };
  config(h, { budget: '4G', resources: { solve: { slots: 8, mem: '1.5G', cpu: 1 }, web: { slots: 2, mem: '2G', cpu: 1 } } });
  const solvers = ['a', 'b'].map(n => gated(t, h, n));
  for (const s of solvers) bg(t, h, ['run', 'solve', ...M, '--', ...s.cmd], { agent: 'solver', ...tight });
  await until(() => board(h).held.length === 2);
  const third = gated(t, h, 'c');
  bg(t, h, ['run', 'solve', '--wait', ...M, '--', ...third.cmd], { agent: 'solver', ...tight });
  await until(() => board(h).waiting.length === 1);
  const web = gated(t, h, 'web');
  bg(t, h, ['run', 'web', '--wait', '-m', 'nightly browser checks', '--', ...web.cmd], { agent: 'web', ...tight });
  await until(() => board(h).waiting.length === 2);
  // 3 GB of 4 handed out: neither fits until a solver ends, and then only one of them does.
  solvers[0].open();
  await until(() => web.ran());
  assert.ok(!third.ran(), 'the solver session waited for the memory it was over its share of');
});

test('a scheduled dibs later job counts as its own session, not its scheduler\'s', async t => {
  const h = tmp(t);
  config(h, { budget: '64G', resources: { heavy: { slots: 2, mem: '0.1G', cpu: 1 } } });
  const solvers = ['a', 'b'].map(n => gated(t, h, n));
  for (const s of solvers) bg(t, h, ['run', 'heavy', ...M, '--', ...s.cmd], { agent: 'solver' });
  await until(() => board(h).held.length === 2);
  const third = gated(t, h, 'c');
  bg(t, h, ['run', 'heavy', '--wait', ...M, '--', ...third.cmd], { agent: 'solver' });
  await until(() => board(h).waiting.length === 1);
  bg(t, h, ['later', 'run']);
  const nightly = gated(t, h, 'nightly');
  const r = sync(h, ['later', 'heavy', '--in', '1s', '-m', 'nightly browser checks', '--', ...nightly.cmd], { agent: 'solver' });
  assert.equal(r.code, 0, r.err);
  await until(() => board(h).waiting.length === 2);
  // The order settles on the next pass after the later job gets in line: a board read straight
  // after can still show the old order (macOS CI, 2026-12-06).
  await until(() => /later l1/.test(board(h).waiting[0]?.label || ''), 15000).catch(() => {});
  assert.match(board(h).waiting[0].label, /later l1/, "the solver's own later job goes before the solver's next one");
  solvers[0].open();
  await until(() => nightly.ran());
  assert.ok(!third.ran());
});
