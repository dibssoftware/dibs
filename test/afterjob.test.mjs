// dibs run --after: a job that waits for another to end before it gets in line.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, bg, until, board, flat, alive } from './helpers.mjs';

const config = (h, c) => fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify(c));

// A job that runs until the test opens its gate, then exits with code.
function gated(t, h, name, code = 0) {
  const gate = path.join(h, `gate-${name}`), ran = path.join(h, `ran-${name}`);
  t.after(() => { try { fs.writeFileSync(gate, ''); } catch {} });
  return { cmd: ['sh', '-c', `touch '${ran}'; while [ ! -e '${gate}' ] && [ -d '${h}' ]; do sleep 0.05; done; exit ${code}`], open: () => fs.writeFileSync(gate, ''), ran: () => fs.existsSync(ran) };
}
async function running(t, h, name, code, words = 'the drift test on the solver') {
  const g = gated(t, h, name, code);
  const p = bg(t, h, ['run', 'heavy', '-m', words, '--', ...g.cmd]);
  await until(() => board(h).held.some(l => l.purpose === words));
  return { ...g, p, id: board(h).held.find(l => l.purpose === words).id };
}

test('--after-ok: the job it waits on fails, so this one never runs and exits 75', async t => {
  const h = tmp(t);
  const drift = await running(t, h, 'drift', 3);
  const flop = gated(t, h, 'flop');
  const p = bg(t, h, ['run', 'test', '--after-ok', `#${drift.id}`, '-m', 'the flop test once drift passes', '--', ...flop.cmd]);
  await until(() => p.err.includes(`waits for #${drift.id}`));
  drift.open();
  assert.equal(await p.done, 75, p.err);
  assert.ok(!flop.ran());
  assert.match(flat(p.err), new RegExp(`#${drift.id} failed \\(exit 3\\), so this didn't join the line \\(--after-ok runs only after a success\\)\\. Your command did NOT run \\(exit 75\\)`));
  assert.deepEqual(board(h).after, [], 'it left the board');
  // Asked again once the job is over, it says the same at once.
  const again = sync(h, ['run', 'test', '--after-ok', `#${drift.id}`, '-m', 'the flop test once drift passes', '--', 'true']);
  assert.equal(again.code, 75, again.err);
});

test('--after: it runs once the job ends, however it ended, and the board shows it as after #N', async t => {
  const h = tmp(t);
  const drift = await running(t, h, 'drift', 3);
  const flop = gated(t, h, 'flop');
  flop.open();
  const p = bg(t, h, ['run', 'test', '--after', `#${drift.id}`, '-m', 'the flop test after drift', '--', ...flop.cmd]);
  await until(() => board(h).after?.length === 1);
  const row = board(h).after[0];
  assert.deepEqual([row.after, row.purpose, row.res], [[drift.id], 'the flop test after drift', ['test']]);
  assert.match(sync(h, ['--detail']).out, new RegExp(`\\nAFTER .*\\n +test +tester .*"the flop test after drift"  \\[after #${drift.id}\\]  #${row.id}`));
  assert.match(flat(sync(h, []).out), new RegExp(`After +#${row.id}: tester's "the flop test after drift" for test runs after #${drift.id} \\(tester's "the drift test on the solver"\\)`));
  assert.match(flat(sync(h, ['mine']).out), new RegExp(`You're waiting for #${drift.id} \\(tester, "the drift test on the solver"\\) to end, then join the line for test runs \\(#${row.id}`));
  assert.ok(!flop.ran());
  drift.open();
  assert.equal(await p.done, 0, p.err);
  assert.match(flat(p.err), new RegExp(`#${drift.id} failed \\(exit 3\\) after \\d+s; joining the line`));
  // It keeps its number in line and on its lease.
  assert.match(p.err, new RegExp(`#${row.id}\\n$`));
});

test('the wait for the other job counts against no wait limit', async t => {
  const h = tmp(t);
  const drift = await running(t, h, 'drift', 0);
  const p = bg(t, h, ['run', 'test', '--max-wait', '1s', '--after-ok', `#${drift.id}`, '-m', 'the flop test once drift passes', '--', 'true']);
  await until(() => p.err.includes('waits for'));
  // Well past its 1s limit before the job it waits on ends.
  await new Promise(r => setTimeout(r, 2500));   // a limit that counted would have fired by now
  assert.equal(p.exitCode, null, p.err);
  drift.open();
  assert.equal(await p.done, 0, p.err);
});

test('--after by the words a job was run with, and on a hold', async t => {
  const h = tmp(t);
  const drift = await running(t, h, 'drift', 0);
  const p = bg(t, h, ['hold', 'sim', '--after', 'drift test', '-m', 'look at the drift results by hand']);
  await until(() => board(h).after?.length === 1);
  assert.deepEqual(board(h).after[0].after, [drift.id]);
  drift.open();
  assert.equal(await p.done, 0, p.err);
  assert.equal(board(h).held.filter(l => l.res.includes('sim')).length, 1, 'the hold was granted');
  const none = sync(h, ['run', 'test', '--after', 'no such words here', '-m', 'the flop test after drift', '--', 'true']);
  assert.equal(none.code, 1, none.err);
  const unknown = sync(h, ['run', 'test', '--after', '#99999', '-m', 'the flop test after drift', '--', 'true']);
  assert.equal(unknown.code, 1, unknown.err);
  assert.match(unknown.err, /Your command did NOT run/);
});

test('the job it waits on never runs: this one says so and exits 75', async t => {
  const h = tmp(t);
  config(h, { resources: { solo: { slots: 1, mem: '0.1G', cpu: 1 } } });
  const first = gated(t, h, 'first');
  bg(t, h, ['run', 'solo', '-m', 'hold the solo slot for a while', '--', ...first.cmd]);
  await until(() => board(h).held.length === 1);
  const waiter = bg(t, h, ['run', 'solo', '--wait', '-m', 'the drift test that never gets its turn', '--', 'true'], { env: { DIBS_THIN: '0' } });
  await until(() => board(h).waiting.length === 1);
  const id = board(h).waiting[0].id;
  const p = bg(t, h, ['run', 'test', '--after', `#${id}`, '-m', 'the flop test after drift', '--', 'touch', path.join(h, 'flop')]);
  await until(() => board(h).after?.length === 1);
  waiter.kill('SIGKILL');
  assert.equal(await p.done, 75, p.err);
  assert.match(flat(p.err), new RegExp(`#${id} never ran .*Your command did NOT run \\(exit 75\\)`));
  assert.ok(!fs.existsSync(path.join(h, 'flop')));
});

test('a job waiting --after another whose caller dies leaves the board', async t => {
  const h = tmp(t);
  const drift = await running(t, h, 'drift', 0);
  const p = bg(t, h, ['run', 'test', '--after', `#${drift.id}`, '-m', 'the flop test after drift', '--', 'true']);
  await until(() => board(h).after?.length === 1);
  p.kill('SIGKILL');
  await p.done;
  assert.ok(!alive(p.pid));
  await until(() => board(h).after.length === 0);
});
