// Environments and accounts as leases with memory (src/envs.mjs): env:staging is one
// holder per project at a time, every turn on it is written down, the next holder hears
// what's there before its command starts, and a one-way one (env:prod) needs the person's yes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, bg, until, board, flat, gitProject, BIN, HOME, PERSON } from './helpers.mjs';
import * as web from '../src/web.mjs';

const WIN = process.platform === 'win32';
const ENVS = { envs: { staging: { about: 'https://staging.example.com' }, prod: { oneWay: 'deploys reach paying users' } } };
function project(t, envs = ENVS) {
  const d = gitProject(t, { '.dibs.json': JSON.stringify(envs) });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one'], { cwd: d });
  // main whatever git's default branch is: a CI runner's git still says master.
  execFileSync('git', ['branch', '-M', 'main'], { cwd: d });
  return d;
}
const envOf = (h, cwd, name) => JSON.parse(sync(h, ['env', name, '--json'], { cwd }).out).envs[0];

test('staging: the next agent to lease it hears what the last one left there, and dibs env keeps the history', async t => {
  const h = tmp(t), p = project(t);
  const first = sync(h, ['run', 'env:staging', '-m', 'ship web in this test', '--', 'sh', '-c', 'exit 0'], { agent: 'web', cwd: p });
  assert.equal(first.code, 0, first.err);
  assert.match(flat(first.err), /env:staging: nothing written down about it yet\. When you're done, say what you left there: dibs env staging left/);
  // Said just after the run, the note fills in that run's entry.
  const note = sync(h, ['env', 'staging', 'left', 'deployed web@1a2b3c'], { agent: 'web', cwd: p });
  assert.equal(note.code, 0, note.err);
  const second = sync(h, ['run', 'env:staging', '-m', 'deploy the web app to staging', '--', 'sh', '-c', 'exit 3'], { agent: 'api', cwd: p });
  assert.equal(second.code, 3);
  assert.match(flat(second.err), /env:staging has "deployed web@1a2b3c" by web, \d+s ago \(ran sh -c exit 0, exit 0, from main@[0-9a-f]+\)/);
  const e = envOf(h, p, 'staging');
  assert.equal(e.about, 'https://staging.example.com');
  assert.deepEqual(e.log.map(x => [x.who, x.left, x.code]), [['api', 'ran sh -c exit 3, exit 3', 3], ['web', 'deployed web@1a2b3c', 0]]);
  assert.match(e.log[1].head, /^main@[0-9a-f]+$/);
  const list = sync(h, ['env'], { cwd: p });
  assert.match(list.out, /env:prod +free\. nothing written down yet\. needs the person's yes/);
  assert.match(list.out, /env:staging +free\. last: "ran sh -c exit 3, exit 3" by api/);
});

test("one holder per project at a time: the same project's staging waits for the command to end, another project's starts", { skip: WIN }, async t => {
  const h = tmp(t), p = project(t), other = project(t);
  const gate = path.join(h, 'gate');
  const first = bg(t, h, ['run', 'env:staging', '-m', 'migrate in this test', '--', 'sh', '-c', `while [ ! -f '${gate}' ]; do sleep 0.1; done`], { agent: 'one', cwd: p });
  await until(() => board(h).held.length === 1);
  const same = bg(t, h, ['run', 'env:staging', '-m', 'deploy the web app to staging', '--', 'true'], { agent: 'two', cwd: p });
  await until(() => board(h).waiting.length === 1);
  const elsewhere = sync(h, ['run', 'env:staging', '-m', 'deploy the web app to staging', '--', 'true'], { agent: 'three', cwd: other });
  assert.equal(elsewhere.code, 0, elsewhere.err);
  assert.equal(same.exitCode, null, 'the same project waits while the first holds it');
  assert.match(envOf(h, p, 'staging').using.map(l => l.who).join(), /^one$/);
  fs.writeFileSync(gate, '');
  assert.equal(await first.done, 0);
  assert.equal(await same.done, 0);
  assert.match(flat(same.err), /env:staging has "ran sh -c while .*" by one/);
});

test('a note left during the lease is what it records; a run whose dibs dies before the exit is written down as lost', { skip: WIN }, async t => {
  const h = tmp(t), p = project(t);
  const r = sync(h, ['run', 'env:staging', '-m', 'deploy the web app to staging', '--', 'sh', '-c', `"${process.execPath}" "${BIN}" env staging left "seeded test data"`], { agent: 'seed', cwd: p });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /env:staging will read "seeded test data" once your #\d+ ends/);
  assert.deepEqual(envOf(h, p, 'staging').log.map(x => [x.who, x.left]), [['seed', 'seeded test data']]);

  const run = bg(t, h, ['run', 'env:staging', '-m', 'deploy the web app to staging', '--', 'sleep', '30'], { agent: 'gone', cwd: p });
  await until(() => board(h).held.length === 1);
  run.kill('SIGKILL');
  await run.done;
  // Whoever reads the state next reaps the lease and writes its end down.
  await until(() => board(h).held.length === 0 && envOf(h, p, 'staging').log.length === 2);
  const lost = envOf(h, p, 'staging').log[0];
  assert.equal(lost.who, 'gone');
  assert.equal(lost.how, 'lost');
  assert.match(lost.left, /dibs lost it before it exited, so it may have stopped half way/);
});

test("prod: leasing it needs the person's yes; no means nothing ran, yes runs it", { skip: WIN }, async t => {
  const h = tmp(t), p = project(t);
  const done = path.join(h, 'shipped');
  const bare = sync(h, ['run', 'env:prod', '--', 'touch', done], { cwd: p });
  assert.equal(bare.code, 2, 'no words to decide on: nothing asked, nothing ran');
  assert.match(flat(bare.err), /needs -m with plain words/);
  const open = () => JSON.parse(sync(h, ['questions', '--json']).out).questions.filter(q => q.state === 'open');

  const no = bg(t, h, ['run', 'env:prod', '-m', 'ship checkout fix', '--', 'touch', done], { agent: 'shipper', cwd: p });
  await until(() => open().length === 1);
  const q = open()[0];
  assert.equal(q.oneWay, true);
  assert.match(q.text, /^May shipper use env:prod of .+ now, to run touch .+shipped\?$/);
  assert.equal(q.cantUndo, 'deploys reach paying users (env:prod is marked one-way)');
  assert.equal(board(h).waiting.length, 0, 'nothing joins the line before the yes');
  assert.equal(sync(h, ['answer', String(q.id), 'no'], PERSON).code, 0);
  assert.equal(await no.done, 78);
  assert.match(flat(no.err), /the person answered "no" to using env:prod, so nothing ran/);
  assert.equal(fs.existsSync(done), false);

  const yes = bg(t, h, ['run', 'env:prod', '-m', 'ship checkout fix', '--', 'touch', done], { agent: 'shipper', cwd: p });
  await until(() => open().length === 1);
  assert.equal(sync(h, ['answer', String(open()[0].id), 'yes'], PERSON).code, 0);
  assert.equal(await yes.done, 0, yes.err);
  assert.equal(fs.readFileSync(done, 'utf8'), '');
  assert.match(flat(yes.err), /the person said yes to env:prod; joining the line for it/);
  assert.equal(envOf(h, p, 'prod').log[0].who, 'shipper');
});

test("a project that names its environments refuses any other name, with the closest one; a project that names none takes any", async t => {
  const h = tmp(t), p = project(t), loose = gitProject(t);
  const typo = sync(h, ['run', 'env:stagin', '-m', 'deploy the web app to stagin', '--', 'true'], { cwd: p });
  assert.equal(typo.code, 2);
  assert.match(flat(typo.err), /env:stagin isn't one of this project's environments \(env:prod, env:staging, named in \.dibs\.json or config\.json "envs"\)\. Did you mean env:staging\? Nothing ran\./);
  const hold = sync(h, ['hold', 'account:asc', '-m', 'upload the build to App Store Connect'], { cwd: p });
  assert.equal(hold.code, 2);
  assert.equal(board(h).held.length, 0, 'nothing was leased');
  const any = sync(h, ['run', 'env:stagin', '-m', 'deploy the web app to stagin', '--', 'true'], { cwd: loose });
  assert.equal(any.code, 0, any.err);
});

test('an environment never goes with a job to another machine', async t => {
  const h = tmp(t), p = project(t);
  const r = sync(h, ['run', 'env:staging', '-m', 'deploy the web app to staging', '--anywhere', '--', 'true'], { cwd: p });
  assert.equal(r.code, 2);
  assert.match(flat(r.err), /env:staging is leased on this machine, where its history is/);
});

test("the page and a look-only phone read every project's environments, without an origin's token", async t => {
  const p = project(t, { envs: { ...ENVS.envs, 'account:asc': {} } });
  execFileSync('git', ['remote', 'add', 'origin', 'https://bot:s3cret@github.com/me/shop.git'], { cwd: p });
  assert.equal(sync(HOME, ['run', 'account:asc', '-m', 'upload build in this test', '--', 'true'], { agent: 'ios', cwd: p }).code, 0);
  assert.equal(web.remoteAccess('GET', '/api/envs', false), null, 'a look-only phone may read it');
  const r = await web.api({ method: 'GET', path: '/api/envs' });
  assert.equal(r.status, 200);
  const e = r.json.envs.find(x => x.res === 'account:asc');
  assert.equal(e.project, 'shop');
  assert.equal(e.repo, 'https://github.com/me/shop.git');
  assert.deepEqual(e.log.map(x => [x.who, x.left]), [['ios', 'ran true, exit 0']]);
  assert.ok(!JSON.stringify(r.json).includes('s3cret'));
  assert.deepEqual(r.json.envs.find(x => x.res === 'env:prod' && x.project === 'shop'), undefined, 'only envs with a history or a holder, across projects');
});
