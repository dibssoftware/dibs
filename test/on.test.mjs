// dibs as one thing to turn on (src/on.mjs): on starts what this computer needs and nothing it doesn't,
// off stops all of it and on brings back the same, connecting something starts what that needs, and
// open signs the person's browser in by itself. A stand-in launchctl and login-items folder: nothing
// here touches the real ones, and a dibs with a home of its own never tries to.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, bg, port, answers, until, posixOnly, AGENT } from './helpers.mjs';

const mac = { skip: process.platform !== 'darwin' && 'login items are launchd\'s here' };

// launchctl as these commands use it: bootstrap loads a plist, bootout lets it go, print says it runs.
function machine(t) {
  const home = tmp(t, 'on'), items = tmp(t, 'login-items'), bin = tmp(t, 'fakebin'), up = path.join(bin, 'up');
  fs.mkdirSync(up);
  fs.writeFileSync(path.join(bin, 'launchctl'), `#!/bin/sh
case "$1" in
  print) l=\${2##*/}; [ -f "${up}/$l" ] || exit 113; echo "	pid = \$(cat "${bin}/pid" 2>/dev/null || echo 4194303)" ;;
  bootstrap) [ -f "${bin}/refuse" ] && { echo "Bootstrap failed: 125: Domain does not support specified action" >&2; exit 125; }; l=\$(basename "$3" .plist); touch "${up}/$l" ;;
  bootout) rm -f "${up}/\${2##*/}" ;;
esac
`, { mode: 0o755 });
  const env = { DIBS_LAUNCHCTL: path.join(bin, 'launchctl'), DIBS_LAUNCH_AGENTS: items, DIBS_ALLOW_UNPATCHED: '1', DIBS_OWNER: '1', DIBS_LINK_WAIT: '300' };
  const parts = () => fs.readdirSync(items).map(f => /^dev\.dibs\.(\w+)\.plist$/.exec(f)[1]).sort();
  const hook = () => { try { return /dibs-guard/.test(fs.readFileSync(path.join(home, 'claude-settings.json'), 'utf8')); } catch { return false; } };
  return { home, up, bin, env, parts, hook, dibs: (...a) => sync(home, a, { agent: '', env }), agent: (...a) => sync(home, a, { env: { ...env, ...AGENT.env } }) };
}

test('dibs on starts the page and the hook, says what to do next in three lines, and off undoes all of it', mac, t => {
  const m = machine(t);
  const r = m.dibs('on');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(m.parts(), ['guard', 'web'], 'nothing is connected, so nothing for that');
  assert.ok(m.hook());
  assert.match(r.out, /dibs is on, and starts by itself when you log in\./);
  for (const next of ['dibs open', 'dibs connect', 'dibs off']) assert.ok(r.out.includes(next), next);
  assert.doesNotMatch(r.out, /relay|coordinator|worker|throttle|guard serve|service/, 'no part of it by name');
  assert.match(m.dibs('on').out, /dibs is on already\./);

  const off = m.dibs('off');
  assert.equal(off.code, 0, off.err);
  assert.deepEqual([m.parts(), m.hook()], [[], false]);
  assert.match(off.out, /dibs is off\./);
  assert.match(m.dibs('off').out, /off already/);
});

test('connecting something starts what it needs, and off then on brings the same back', mac, t => {
  const m = machine(t);
  const p = m.dibs('connect', '--phone');
  assert.equal(p.code, 0, p.err);
  assert.deepEqual(m.parts(), ['guard', 'relay', 'web']);
  m.dibs('off');
  assert.deepEqual(m.parts(), []);
  m.dibs('on');
  assert.deepEqual(m.parts(), ['guard', 'relay', 'web']);
  // One that died is started again, and the rest left alone.
  fs.rmSync(path.join(m.up, 'dev.dibs.relay'));
  assert.match(m.dibs('on').out, /dibs is on, /);
  assert.ok(fs.existsSync(path.join(m.up, 'dev.dibs.relay')));
});

test('an agent may set dibs up, but turning it off, on again after that, and signing a browser in are the person\'s', mac, t => {
  const m = machine(t);
  for (const c of ['off', 'open']) { const r = m.agent(c); assert.notEqual(r.code, 0, c); assert.match(r.err, /person/, c); }
  assert.equal(m.agent('on').code, 0);
  assert.deepEqual([m.parts(), m.hook()], [['guard', 'web'], true]);
  m.dibs('off');
  const no = m.agent('on');
  assert.notEqual(no.code, 0);
  assert.match(no.err, /the person turned dibs off here/);
  m.agent('connect');
  assert.deepEqual([m.parts(), m.hook()], [[], false], 'nor does an agent\'s connecting something turn it on again');
  m.dibs('on');
  fs.rmSync(path.join(m.up, 'dev.dibs.web'));
  assert.equal(m.agent('on').code, 0);
  assert.ok(fs.existsSync(path.join(m.up, 'dev.dibs.web')));
});

test('dibs on gives a hook from before an upgrade what this version adds, an agent\'s too', mac, t => {
  const m = machine(t), file = path.join(m.home, 'claude-settings.json');
  const ears = () => (fs.readFileSync(file, 'utf8').match(/dibs-ear/g) || []).length;
  for (const run of [m.dibs, m.agent]) {
    m.dibs('on');
    // As 0.0.198 wrote it: no dibs-ear.
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const ev of Object.keys(s.hooks)) s.hooks[ev] = s.hooks[ev].filter(g => !/dibs-ear/.test(JSON.stringify(g)));
    fs.writeFileSync(file, JSON.stringify(s));
    assert.equal(ears(), 0);
    assert.equal(run('on').code, 0);
    assert.equal(ears(), 2);
  }
});

test('dibs off is remembered even when only the hook was in, and connecting something ends it', mac, t => {
  const m = machine(t);
  m.dibs('guard', 'install');
  m.dibs('off');
  assert.equal(m.hook(), false);
  assert.match(m.agent('on').err, /the person turned dibs off here/);
  assert.match(m.dibs('on', '--installed').out, /still off here/);
  m.dibs('connect', '--phone');
  assert.match(m.dibs('on', '--installed').out, /dibs is on/);
});

test('after an upgrade, dibs on starts again what still runs the old code', mac, t => {
  const m = machine(t);
  m.dibs('on');
  const pid = x => fs.writeFileSync(path.join(m.bin, 'pid'), String(x));
  // launchd itself has run since before these files were put here; this test, since after.
  pid(1);
  assert.match(m.dibs('on').out, /dibs is on, /);
  pid(process.pid);
  assert.match(m.dibs('on').out, /dibs is on already\./);
});

test('where the system won\'t have it, agents still take turns, and the command that asked still finishes', mac, t => {
  const m = machine(t);
  fs.writeFileSync(path.join(m.bin, 'refuse'), '');
  const r = m.dibs('on');
  assert.equal(r.code, 1, r.err);
  assert.match(r.out, /^Your agents take turns now, but dibs couldn't set itself to run in the background: .*Domain does not support/m);
  assert.ok(m.hook());
  // A pairing's code is made after this, and a join's is already spent: neither may end here.
  const p = m.dibs('connect', '--phone');
  assert.equal(p.code, 0, p.err);
  assert.match(p.out, /couldn't set itself to run in the background here/);
  assert.match(p.out, /#p=/);
});

test('an agent bringing dibs back starts only what the person had', mac, t => {
  const m = machine(t);
  m.dibs('on');
  m.dibs('service', 'remove', 'guard');
  fs.rmSync(path.join(m.up, 'dev.dibs.web'));
  assert.equal(m.agent('on').code, 0);
  assert.deepEqual(m.parts(), ['web']);
});

test('a dibs with a home of its own never adds itself to the login items', t => {
  const home = tmp(t, 'own');
  const r = sync(home, ['on'], { agent: '', env: { DIBS_OWNER: '1', DIBS_ALLOW_UNPATCHED: '1' } });
  assert.equal(r.code, 2);
  assert.match(r.err, /DIBS_HOME/);
  const c = sync(home, ['connect', '--phone'], { agent: '', env: { DIBS_OWNER: '1' } });
  assert.equal(c.code, 0, c.err);
  assert.match(c.out, /Turn dibs on: dibs on/);
});

test('dibs open hands the browser an address that signs it in once', { skip: posixOnly('a shell script stands in for the browser') }, async t => {
  const home = tmp(t, 'open'), p = await port(), said = path.join(home, 'opened');
  bg(t, home, ['web', '--port', String(p)]);
  await until(() => answers(p));
  const browser = path.join(home, 'browser');
  fs.writeFileSync(browser, `#!/bin/sh\nprintf %s "$1" > "${said}"\n`, { mode: 0o755 });
  const r = sync(home, ['open'], { agent: '', env: { DIBS_OWNER: '1', DIBS_WEB_PORT: String(p), DIBS_OPEN: browser } });
  assert.equal(r.code, 0, r.err);
  await until(() => fs.existsSync(said) && fs.readFileSync(said, 'utf8'));
  const [, code] = /^http:\/\/127\.0\.0\.1:\d+\/#code=([A-Z0-9-]+)$/.exec(fs.readFileSync(said, 'utf8'));
  assert.ok(!r.out.includes(code), 'the code stays out of the terminal');
  const login = () => fetch(`http://127.0.0.1:${p}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
  assert.equal((await login()).status, 200);
  assert.notEqual((await login()).status, 200, 'once');
});

test('the first install opens the person\'s page and stops there; an update, an agent or a page that doesn\'t come up gets words', mac, async t => {
  const m = machine(t), p = await port(), said = path.join(m.home, 'opened'), browser = path.join(m.home, 'browser');
  fs.writeFileSync(browser, `#!/bin/sh\nprintf %s "$1" > "${said}"\n`, { mode: 0o755 });
  const env = { ...m.env, DIBS_WEB_PORT: String(p), DIBS_OPEN: browser };
  const on = (args, more = {}) => sync(m.home, ['on', '--installed', ...args], { agent: '', env: { ...env, ...more } });
  assert.match(on([]).out, /See your agents +dibs open/);
  assert.match(on(['--first'], { ...AGENT.env, DIBS_OWNER: undefined }).out, /See your agents +dibs open/);
  assert.ok(!fs.existsSync(said));
  const web = bg(t, m.home, ['web', '--port', String(p)]);
  await until(() => answers(p));
  const r = on(['--first']);
  assert.equal(r.out, 'dibs is on, and starts by itself when you log in.\n\nYour page is open in your browser. Connect your phone there.\n');
  await until(() => fs.existsSync(said) && fs.readFileSync(said, 'utf8'));
  assert.match(fs.readFileSync(said, 'utf8'), /^http:\/\/127\.0\.0\.1:\d+\/#code=/);
  // Home on this computer offers a phone until one is connected.
  const code = /#code=(.+)$/.exec(fs.readFileSync(said, 'utf8'))[1];
  const { token } = await (await fetch(`http://127.0.0.1:${p}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) })).json();
  const brief = async () => (await fetch(`http://127.0.0.1:${p}/api/brief`, { headers: { Authorization: `Bearer ${token}` } })).json();
  assert.equal((await brief()).alone, true);
  fs.writeFileSync(path.join(m.home, 'relay.json'), JSON.stringify({ devices: { d1: { name: 'iPhone', created: Date.now() } } }));
  assert.equal((await brief()).alone, undefined);
  web.kill();
});

test('dibs connect <code> is the other computer\'s half, the same as dibs join', t => {
  const home = tmp(t, 'other');
  const r = sync(home, ['connect', 'ABCD-EFGH', '--at', 'http://127.0.0.1:9'], { agent: '', env: { DIBS_OWNER: '1' } });
  assert.notEqual(r.code, 0);
  assert.match(r.err, /no coordinator holding that code|can't reach|answered/);
});
