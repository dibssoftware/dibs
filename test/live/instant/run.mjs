// A message to an agent that's doing nothing, for real: the installed Claude Code, run as T3 and the
// Agent SDK run it (stream-json, input held open), in a throwaway home with this checkout's hooks and
// helper, against a scripted model on this machine (no paid call). Checks that dibs tell reaches the
// model by itself while the agent is idle, twice, and while it works, and that no turn goes to starting
// a listener. Prints how long each took from the command to the model. Not in the suite: it needs
// Claude Code installed.
//
//   node test/live/instant/run.mjs
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs'; import http from 'node:http'; import os from 'node:os'; import path from 'node:path';
const ROOT = path.join(import.meta.dirname, '..', '..', '..'), BIN = path.join(ROOT, 'bin', 'dibs.mjs');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'dibs-instant-')), cfg = path.join(D, 'cfg'), PORT = 18971, wait = ms => new Promise(r => setTimeout(r, ms));
for (const x of ['cfg', 'dibs', 'work']) fs.mkdirSync(path.join(D, x));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|T3CODE|AI_AGENT|ANTHROPIC|DIBS)/.test(k)));
const dibs = { ...clean, DIBS_HOME: path.join(D, 'dibs'), DIBS_SESSIONS: path.join(cfg, 'sessions'), DIBS_CLAUDE_SETTINGS: path.join(cfg, 'settings.json'), DIBS_NO_SESSION: '1', DIBS_OWNER: '1' };
const run = (args, env = dibs) => new Promise(r => execFile(process.execPath, [BIN, ...args], { env }, (e, out, err) => r({ code: e?.code || 0, out, err })));
let bad = 0; const ok = (c, what) => { console.log(`${c ? 'ok' : 'NOT OK'} - ${what}`); if (!c) bad++; };

const asked = []; let n = 0;
const model = http.createServer((q, r) => { let b = ''; q.on('data', d => b += d); q.on('end', () => {
  if (!/\/v1\/messages(\?|$)/.test(q.url)) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end('{"input_tokens":10}'); }
  const j = JSON.parse(b), main = (j.tools || []).some(t => t.name === 'Bash'), last = JSON.stringify(j.messages?.at(-1)?.content ?? '');
  if (main) asked.push({ at: performance.now(), last, all: b });
  const s = main && /run the slow thing/.test(last) ? { command: 'sleep 2; echo slept' } : { text: main ? `answer ${++n}` : 'ok' };
  const m = { id: `msg_${Math.random()}`, type: 'message', role: 'assistant', model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  if (!j.stream) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ ...m, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' })); }
  r.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of [{ type: 'message_start', message: m }, { type: 'content_block_start', index: 0, content_block: s.command ? { type: 'tool_use', id: `toolu_${asked.length}`, name: 'Bash', input: {} } : { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: s.command ? { type: 'input_json_delta', partial_json: JSON.stringify({ command: s.command, description: 'wait' }) } : { type: 'text_delta', text: s.text } }, { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: s.command ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }, { type: 'message_stop' }]) r.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  r.end(); }); }).listen(PORT, '127.0.0.1');

fs.writeFileSync(path.join(cfg, 'settings.json'), '{}');
await run(['guard', 'install', '--settings', path.join(cfg, 'settings.json')]);
const guard = spawn(process.execPath, [BIN, 'guard', 'serve'], { env: dibs, stdio: 'ignore' });
for (let i = 0; i < 100 && !fs.existsSync(path.join(D, 'dibs', 'guard.sock')); i++) await wait(50);
const claude = spawn(path.join(os.homedir(), '.local', 'bin', 'claude'), ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions', '-n', 'sleepy'],
  { cwd: path.join(D, 'work'), env: { ...dibs, CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_ENTRYPOINT: 't3-code', ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}`, ANTHROPIC_API_KEY: 'sk-ant-local-test-000000000000000000' } });
let turns = 0, buf = ''; claude.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { if (JSON.parse(l).type === 'result') turns++; } catch {} } });
const say = text => claude.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`);
const until = async (f, ms = 15000) => { for (const t = performance.now(); performance.now() - t < ms;) { if (f()) return true; await wait(10); } return false; };
try {
  say('Say only: ready');
  ok(await until(() => turns === 1), 'the agent is up, and done with its first turn');
  await wait(1200);
  ok(asked.length === 1 && !/dibs listen/.test(asked[0].all.replace(/Don.t run dibs listen/g, '')), 'no turn went to starting a listener');
  const id = JSON.parse(Object.values(fs.readdirSync(path.join(cfg, 'sessions')).filter(f => /^\d+\.json$/.test(f)).map(f => fs.readFileSync(path.join(cfg, 'sessions', f), 'utf8')))[0]).name || 'sleepy';
  const push = async (text, what) => { const t = performance.now(), r = await run(['tell', id, text], { ...dibs, DIBS_AGENT: 'laptop-agent', DIBS_OWNER: '' }), took = performance.now() - t;
    const got = await until(() => asked.some(a => a.last.includes(text))); const at = asked.find(a => a.last.includes(text))?.at - t;
    ok(got, `${what}: the model had it ${Math.round(at)} ms after dibs tell started (the command itself took ${Math.round(took)} ms) - ${(r.out || r.err).trim().slice(0, 140)}`); };
  await push('the build is green', 'idle');
  await until(() => turns === 2); await wait(600);
  await push('and the tests too', 'idle again');
  await until(() => turns === 3); await wait(600);
  say('run the slow thing'); await until(() => /sleep 2/.test(JSON.stringify(asked.at(-1))) || asked.length >= 4); await wait(500);
  await push('one more while you work', 'in the middle of a 2 s command');
  await wait(1500);
  const told = asked.filter(a => /the build is green/.test(a.last)).length;
  ok(told === 1, 'handed over once');
} finally { claude.kill('SIGKILL'); guard.kill(); model.close(); model.closeAllConnections(); await wait(300); fs.rmSync(D, { recursive: true, force: true }); }
process.exit(bad ? 1 : 0);
