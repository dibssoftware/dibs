// A part of dibs that keeps running notices when dibs is updated under it, and lets the new version take over
// (src/service.mjs renew). Each runs from a copy of dibs whose version file the test changes, as an update does.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { tmp, env, track, until, port, answers, wait, posixOnly, sync, bg, gitProject, AGENT, BIN } from './helpers.mjs';

const ROOT = path.join(path.dirname(BIN), '..');
const skip = posixOnly('nothing starts a part of dibs again on Windows, so none leaves');

function part(t, kind, args, { kept = true, home = tmp(t, kind) } = {}) {
  const copy = tmp(t, 'copy');
  // test/ too: helpers' env() has dibs load the suite's fakes from there.
  for (const d of ['bin', 'src', 'web', 'docs', 'test', 'package.json']) fs.cpSync(path.join(ROOT, d), path.join(copy, d), { recursive: true });
  // As launchd and systemd mark what they run: by name, and by pid.
  const mark = !kept ? '' : process.platform === 'darwin' ? `XPC_SERVICE_NAME=dev.dibs.${kind} ` : 'SYSTEMD_EXEC_PID=$$ ';
  const p = track(t, spawn('/bin/sh', ['-c', `${mark}exec "$0" "$@"`, process.execPath, path.join(copy, 'bin', 'dibs.mjs'), ...args],
    { env: { ...env(home), DIBS_RENEW_EVERY: '150', XPC_SERVICE_NAME: '', SYSTEMD_EXEC_PID: '' }, stdio: ['ignore', 'pipe', 'pipe'] }));
  p.out = '';
  for (const o of [p.stdout, p.stderr]) o.on('data', d => { p.out += d; });
  p.gone = new Promise(r => p.on('close', (code, sig) => r(sig || code)));
  const up = async is => until(async () => { assert.equal(p.exitCode, null, `it never came up:\n${p.out}`); return is(); });
  return { p, up, home, update: () => fs.appendFileSync(path.join(copy, 'src', 'version.mjs'), '// an update\n') };
}

for (const [kind, args, up] of [['throttle', ['throttle', '--watch'], /throttling:/], ['guard', ['guard', 'serve'], /answering the Claude Code hook/]])
  test(`${kind} leaves for the new version, cleanly`, { skip }, async t => {
    const x = part(t, kind, args);
    await x.up(() => up.test(x.p.out));
    await wait(600);
    assert.equal(x.p.exitCode, null, 'stays while nothing changed');
    x.update();
    assert.equal(await x.p.gone, 0, 'exit 0: leaving for an update is no crash');
    assert.match(x.p.out, /dibs was updated: leaving, so the new version takes over/);
  });

test('the page leaves for the new version, and one started by hand stays', { skip }, async t => {
  const [a, b] = [await port(), await port()];
  const kept = part(t, 'web', ['web', '--port', String(a)]), byHand = part(t, 'web', ['web', '--port', String(b)], { kept: false });
  await kept.up(() => answers(a));
  await byHand.up(() => answers(b));
  kept.update(); byHand.update();
  assert.equal(await kept.p.gone, 0);
  await wait(600);
  assert.ok(await answers(b), 'nothing would start it again');
});

test('the coordinator and a worker leave for the new version without losing a job', { skip }, async t => {
  const at = await port(), serve = part(t, 'serve', ['serve', '--listen', String(at), '--bind', '127.0.0.1']);
  await serve.up(async () => fs.existsSync(path.join(serve.home, 'remote.json')) && await answers(at));
  const { token } = JSON.parse(fs.readFileSync(path.join(serve.home, 'remote.json'), 'utf8'));
  const home = tmp(t, 'worker'), sender = tmp(t, 'sender');
  for (const [h, name] of [[home, 'alpha'], [sender, 'gamma']]) assert.equal(sync(h, ['join', `127.0.0.1:${at}`, token, '--name', name], AGENT).code, 0);
  const worker = part(t, 'worker', ['worker'], { home });
  await worker.up(() => JSON.parse(sync(sender, ['machines', '--json']).out || '{}').machines?.length);
  const job = bg(t, sender, ['run', '-m', 'check how dibs handles this', 'test', '--on', 'alpha', '--', 'sh', '-c', 'echo before; sleep 6; echo after; exit 5'], { cwd: gitProject(t) });
  await until(() => job.out.includes('before'));
  // Both have a new version under them. The coordinator goes with the job running; the worker, which runs it, waits.
  worker.update(); serve.update();
  assert.equal(await serve.p.gone, 0);
  assert.equal(worker.p.exitCode, null, 'not with a job in its hands');
  // What launchd does next.
  const again = part(t, 'serve', ['serve', '--listen', String(at), '--bind', '127.0.0.1'], { home: serve.home });
  assert.equal(await job.done, 5, job.err);
  assert.equal(job.out, 'before\nafter\n');
  assert.match(again.p.out, /picked up again after a restart/);
  assert.equal(await worker.p.gone, 0);
  assert.match(worker.p.out, /ended: exit 5[^]*dibs was updated: leaving, so the new version takes over/);
});
