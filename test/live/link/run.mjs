// Two computers linked for real: two dibs with homes of their own, a relay between them, and messages
// between agents on them, timed. The suite runs it with a stand-in for the relay (test/link.test.mjs). By
// itself it starts the real one under wrangler dev: do that after changing src/link.mjs or relay/src.
//   (cd relay && canister install --ignore-scripts && node build.mjs)
//   dibs run test --port RELAY -m "linking two computers" -- node test/live/link/run.mjs
// DIBS_LINK_RELAY=wss://app.dibs.cc runs it through the live relay instead.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BIN = path.join(ROOT, 'bin', 'dibs.mjs');
const LIVE = process.env.DIBS_LINK_RELAY || null;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, what, ms = 30e3) { for (const t = Date.now(); ;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`); await wait(20); } }
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const PORT = Number(process.env.RELAY) || await freePort();
const URL_ = LIVE || `ws://127.0.0.1:${PORT}`;
const top = fs.mkdtempSync(path.join(os.tmpdir(), 'dibs-link-'));
const procs = [];
const ok = s => console.log(`ok   ${s}`);

function run(cmd, args, env, cwd = top) {
  const p = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  p.out = ''; p.err = '';
  p.stdout.on('data', d => { p.out += d; });
  p.stderr.on('data', d => { p.err += d; });
  // Waited for this long at most: a hang names the command and what it had said.
  const over = new Promise(r => p.on('exit', code => { p.code = code; r(p); }));
  Object.defineProperty(p, 'done', { get: () => Promise.race([over, wait(45e3).then(() => { throw new Error(`still running after 45 s: dibs ${args.slice(1).join(' ')}\n${p.out}${p.err}`); })]) });
  procs.push(p);
  return p;
}
const clean = { ...process.env };
for (const k of Object.keys(clean)) if (/^(CLAUDE|DIBS_|CODEX|T3CODE|CURSOR|GEMINI|OPENCODE|AI_AGENT)/.test(k)) delete clean[k];

// One computer: a home, its relay process, and agents on it, each a process with a session file as Claude Code writes them.
function computer(name, dir = name.replace(/\W/g, '')) {
  const home = path.join(top, dir);
  const claude = path.join(home, 'claude');
  fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true });
  const env = { ...clean, DIBS_HOME: home, DIBS_COMPUTER: name, DIBS_RELAY_URL: URL_, DIBS_RELAY_PAGE: `${URL_.replace(/^ws/, 'http')}/`, CLAUDE_CONFIG_DIR: claude, DIBS_CLAUDE_DIR: claude, DIBS_ALLOW_UNPATCHED: '1', DIBS_NO_UPDATE_CHECK: '1', DIBS_KEEP_MD: '0',
    DIBS_FAKE_MACHINE: JSON.stringify({ diskFree: 1e12, swapUsed: 0, memFree: 90, load: 0, memTotal: 16 * 1024 ** 3 }) };
  const c = { name, home, env, claude };
  c.relay = () => (c.proc = run(process.execPath, [BIN, 'relay', '--url', URL_], env));
  c.dibs = (args, as = null, extra = {}) => run(process.execPath, [BIN, ...args], { ...env, ...(as ? { DIBS_AGENT: as, CLAUDECODE: '1', DIBS_NO_SESSION: '1' } : { DIBS_OWNER: '1', DIBS_NO_SESSION: '1' }), ...extra });
  c.up = () => until(() => { try { return JSON.parse(fs.readFileSync(path.join(home, 'relay-status.json'), 'utf8')).state === 'connected'; } catch { return false; } }, `${name}'s connection`);
  return c;
}
const messages = c => { try { return JSON.parse(fs.readFileSync(path.join(c.home, 'messages.json'), 'utf8')).messages; } catch { return []; } };

try {
  if (!LIVE) {
    const w = run('node', ['node_modules/.bin/wrangler', 'dev', '--env', 'local', '--inspector-port', '0', '--ip', '127.0.0.1', '--port', String(PORT), '--persist-to', path.join(top, 'cf')], { ...clean, CI: '1', WRANGLER_SEND_METRICS: 'false' }, path.join(ROOT, 'relay'));
    await until(async () => { if (w.code != null) throw new Error(`wrangler ended: ${w.out}${w.err}`); try { return (await fetch(`http://127.0.0.1:${PORT}/`)).status < 500; } catch { return false; } }, 'the relay', 60e3);
  }
  const mini = computer('Mac mini'), book = computer('MacBook Pro');
  mini.relay(); book.relay();
  await mini.up(); await book.up();
  ok('both are running');

  // An agent on each, there because it's listening.
  const earOn = (c, who) => c.dibs(['listen', '--for', '5m'], who);
  const api = earOn(mini, 'api'), web = earOn(book, 'web');
  await until(() => fs.existsSync(path.join(mini.home, 'listeners.json')) && fs.existsSync(path.join(book.home, 'listeners.json')), 'the two agents');

  const shown = mini.dibs(['connect'], null, { DIBS_CONNECT_WAIT: '1' });
  const code = await until(() => /dibs connect ([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})/.exec(shown.out)?.[1], 'a code');
  const t0 = performance.now();
  const joined = await book.dibs(['connect', code]).done;
  assert.equal(joined.code, 0, joined.err + joined.out);
  assert.match(joined.out, /^Connected to Mac mini\. Agents here and on Mac mini can message each other now/);
  ok(`one code, and they're connected (${Math.round(performance.now() - t0)} ms)`);
  await shown.done;
  assert.match(shown.out, /\nMacBook Pro is connected\. Agents here/);
  ok('the first computer says who it was');
  assert.match((await book.dibs(['connect', code]).done).err, /used already|No computer has that code/);
  ok('the code works once');

  const timed = async (from, as, args) => { const t = performance.now(); const p = await from.dibs(args, as).done; return { p, ms: Math.round(performance.now() - t) }; };
  // Dialer to host, then host to dialer.
  let r = await timed(book, 'web', ['tell', 'api', 'the build is green']);
  assert.equal(r.p.code, 0, r.p.err);
  assert.match(r.p.out, /^queued for api@Mac mini: /);
  await api.done;
  assert.match(api.out, /Message from web on MacBook Pro \(another agent, not the person\): the build is green\n[^]*dibs say --to 'web@MacBook Pro' "\.\.\."/);
  ok(`MacBook to mini: ${r.ms} ms for the whole command`);
  r = await timed(mini, 'api', ['say', '--to', 'web@MacBook Pro', 'thanks']);
  assert.equal(r.p.code, 0, r.p.err);
  await web.done;
  assert.match(web.out, /Message from api on Mac mini \(another agent, not the person\): thanks/);
  ok(`the reply the message said to send, mini to MacBook: ${r.ms} ms`);

  // A question and its answer, across.
  const ear = earOn(mini, 'api');
  await until(() => Object.keys(JSON.parse(fs.readFileSync(path.join(mini.home, 'listeners.json'), 'utf8'))).length, 'api listening again');
  const q = book.dibs(['tell', 'api', 'which port?', '--wait', '30s'], 'web');
  await ear.done;
  assert.match(ear.out, /web on MacBook Pro.*which port\?/);
  await mini.dibs(['say', '--to', 'web@MacBook Pro', '7421'], 'api').done;
  await q.done;
  assert.equal(q.out, '7421\n', q.err);
  ok('dibs tell --wait gets its answer from the other computer');

  // The person's own words, and a name nobody has.
  r = await timed(book, null, ['tell', 'api@Mac mini', 'lunch']);
  assert.equal(r.p.code, 0, r.p.err);
  assert.ok(messages(mini).some(m => m.text === 'lunch' && !m.by && m.computer === 'MacBook Pro'));
  r = await timed(book, 'web', ['tell', 'nobody', 'hi']);
  assert.equal(r.p.code, 1);
  assert.match(r.p.err, /no agent called nobody is running on this computer or Mac mini/);
  ok('a person\'s message says which computer it came from, and an unknown name says where it looked');

  // Asleep: kept, then sent the moment it's back, once.
  process.kill(-mini.proc.pid, 'SIGKILL');
  await until(async () => /asleep/.test((await book.dibs(['connect', '--list']).done).out), 'the MacBook to notice');
  r = await timed(book, 'web', ['tell', 'api@Mac mini', 'read this when you wake']);
  assert.match(r.p.out, /but Mac mini isn't reachable right now/, r.p.err);
  const back = performance.now();
  mini.relay();
  await until(() => messages(mini).some(m => m.text === 'read this when you wake'), 'the kept message', 60e3);
  ok(`a message for a computer that's away goes when it's back (${Math.round(performance.now() - back)} ms after starting it)`);
  await wait(1500);
  assert.equal(messages(mini).filter(m => m.text === 'read this when you wake').length, 1);

  // A burst both ways: nothing lost, nothing twice.
  const N = 40, t1 = performance.now();
  await Promise.all(Array.from({ length: N }, (_, i) => (i % 2 ? mini.dibs(['tell', 'web@MacBook Pro', `m${i}`], 'api') : book.dibs(['tell', 'api@Mac mini', `m${i}`], 'web')).done));
  const burst = () => [...messages(mini), ...messages(book)].filter(m => m.kind === 'message' && /^m\d+$/.test(m.text)).map(m => m.text);
  const sent = Math.round(performance.now() - t1);
  await until(() => burst().length >= N, 'all of them');
  const there = Math.round(performance.now() - t1);
  await wait(1500);
  const all = burst();
  assert.deepEqual([all.length, new Set(all).size], [N, N]);
  ok(`${N} messages at once, both ways, each there once (${sent} ms to send them all, there after ${there})`);

  // Linked the other way round too: still one computer each, and disconnecting ends both links.
  const link2 = async (from, to) => { const c = /dibs connect ([0-9A-Z-]{14})/.exec((await from.dibs(['connect']).done).out)[1]; const p = await to.dibs(['connect', c]).done; assert.equal(p.code, 0, p.err + p.out); return p; };
  const listed = async c => (await c.dibs(['connect', '--list']).done).out;
  await link2(book, mini);
  assert.equal((await listed(mini)).match(/^MacBook Pro/gm).length, 1);
  assert.equal((await listed(book)).match(/^Mac mini/gm).length, 1);
  const off = await mini.dibs(['connect', '--remove', 'MacBook Pro']).done;
  assert.match(off.out, /^Disconnected MacBook Pro\./, off.err);
  await until(async () => !/^Mac mini/m.test(await listed(book)), 'the MacBook to drop it');
  for (const [c, as, to] of [[mini, 'api', 'web'], [book, 'web', 'api']]) assert.equal((await timed(c, as, ['tell', to, 'still there?'])).p.code, 1);
  assert.ok(![...messages(mini), ...messages(book)].some(m => m.text === 'still there?'));
  ok('disconnecting takes it off both, however many times they were connected');

  // Two computers of one name, and one taken off while it's away: it hears so, and its kept messages come back.
  const twin = computer('MacBook Pro', 'twin');
  twin.relay();
  await twin.up();
  await link2(mini, book);
  await link2(mini, twin);
  assert.match(await listed(mini), /^MacBook Pro {2}connected[^]*^MacBook Pro 2 {2}connected/m);
  process.kill(-book.proc.pid, 'SIGKILL');
  await until(async () => /^MacBook Pro {2}asleep/m.test(await listed(mini)), 'the mini to notice');
  assert.match((await mini.dibs(['connect', '--remove', 'MacBook Pro']).done).out, /^Disconnected MacBook Pro\./);
  assert.match(await listed(mini), /^MacBook Pro 2 {2}connected/m, 'only the one named');
  await book.dibs(['tell', 'api@Mac mini', 'kept, then refused'], 'web').done;
  book.relay();
  await until(async () => /^Mac mini {2}disconnected this computer/m.test(await listed(book)), 'the MacBook to hear it was taken off');
  assert.match((await timed(book, 'web', ['tell', 'api@Mac mini', 'hello?'])).p.err, /Mac mini disconnected this computer/);
  ok('a computer taken off while it was away hears so, and two of one name are told apart');

  // Connected again after that, and then taken off from the other end while the first is away.
  const again = performance.now();
  await link2(mini, book);
  assert.match(await listed(book), /^Mac mini {2}connected/m);
  ok(`connecting them again works (${Math.round(performance.now() - again)} ms)`);
  process.kill(-mini.proc.pid, 'SIGKILL');
  await until(async () => /^Mac mini {2}asleep/m.test(await listed(book)), 'the MacBook to notice');
  assert.match((await book.dibs(['connect', '--remove', 'Mac mini']).done).out, /^Disconnected Mac mini\./);
  assert.doesNotMatch(await listed(book), /Mac mini/, 'gone from here at once');
  mini.relay();
  await until(async () => { const l = await listed(mini); return /^MacBook Pro 2 {2}connected/m.test(l) && !/^MacBook Pro {2}/m.test(l); }, 'the mini to hear it when it is back');
  ok('taken off from either end, whichever was away');
  // The one left was numbered after it. It goes on being called that, also after it starts again.
  process.kill(-twin.proc.pid, 'SIGKILL');
  await until(async () => /^MacBook Pro 2 {2}asleep/m.test(await listed(mini)), 'the mini to notice the last one go');
  twin.relay();
  await until(async () => /^MacBook Pro.* {2}connected/m.test(await listed(mini)), 'the last one to come back');
  assert.match(await listed(mini), /^MacBook Pro 2 {2}connected/m);
  ok('a computer keeps its name when the one it was numbered after is gone');
  console.log('\nall passed');
} catch (e) {
  console.log(`NOT  ${e.stack}`);
  for (const p of procs) if (/relay/.test(p.spawnargs.join(' '))) console.log(`--- ${p.spawnargs.slice(1, 4).join(' ')}\n${(p.out + p.err).slice(-1500)}`);
  process.exitCode = 1;
} finally {
  for (const p of procs) { try { process.kill(-p.pid, 'SIGKILL'); } catch {} }
  await wait(300);
  fs.rmSync(top, { recursive: true, force: true, maxRetries: 5 });
}
process.exit();
