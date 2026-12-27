// Is any message lost? Real Claude Code sessions, as T3 runs them, against a scripted model on this machine (no paid
// call). "moments" writes to an agent at every moment of its turn. "closing" ends the session just as a message
// lands, then opens it again: the message has to be read once, and its writer told. Found six of eight lost on
// 2026-12-25. Not in the suite: it needs Claude Code installed.
//
//   node test/live/closing/run.mjs closing 5
//   node test/live/closing/run.mjs moments 6
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs'; import http from 'node:http'; import os from 'node:os'; import path from 'node:path';
const ROOT = process.env.ROOT || path.join(import.meta.dirname, '..', '..', '..'), BIN = path.join(ROOT, 'bin', 'dibs.mjs');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'dibs-instant-')), cfg = path.join(D, 'cfg'), PORT = Number(process.env.PORT) || 18970, wait = ms => new Promise(r => setTimeout(r, ms));
for (const x of ['cfg', 'dibs', 'work']) fs.mkdirSync(path.join(D, x));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|T3CODE|AI_AGENT|ANTHROPIC|DIBS)/.test(k)));
const dibs = { ...clean, DIBS_HOME: path.join(D, 'dibs'), DIBS_SESSIONS: path.join(cfg, 'sessions'), DIBS_CLAUDE_SETTINGS: path.join(cfg, 'settings.json'), DIBS_NO_SESSION: '1', DIBS_OWNER: '1' };
const run = (args, env = dibs) => new Promise(r => execFile(process.execPath, [BIN, ...args], { env }, (e, out, err) => r({ code: e?.code || 0, out, err })));
let bad = 0; const ok = (c, what) => { console.log(`${c ? 'ok' : 'NOT OK'} - ${what}`); if (!c) bad++; };


const mode = process.argv[2], N = Number(process.argv[3] || 20), asked = []; let n = 0;
const model = http.createServer((q, r) => { let b = ''; q.on('data', d => b += d); q.on('end', async () => {
  if (!/\/v1\/messages(\?|$)/.test(q.url)) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end('{"input_tokens":10}'); }
  const j = JSON.parse(b), main = (j.tools || []).some(t => t.name === 'Bash'), last = JSON.stringify(j.messages?.at(-1)?.content ?? '');
  asked.push({ at: Date.now(), main, last });
  const cmd = main && /ping \d+/.test(last) && !/tool_result/.test(last);
  await wait(150 + Math.random() * 250);
  const m = { id: `msg_${Math.random()}`, type: 'message', role: 'assistant', model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  if (!j.stream) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ ...m, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' })); }
  r.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of [{ type: 'message_start', message: m }, { type: 'content_block_start', index: 0, content_block: cmd ? { type: 'tool_use', id: `toolu_${asked.length}`, name: 'Bash', input: {} } : { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: cmd ? { type: 'input_json_delta', partial_json: JSON.stringify({ command: 'sleep 0.2; echo fine', description: 'answer' }) } : { type: 'text_delta', text: `answer ${++n}` } }, { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: cmd ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }, { type: 'message_stop' }]) r.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  r.end(); }); }).listen(PORT, '127.0.0.1');
const logger = path.join(D, 'log.sh'), LOG = path.join(D, 'hooks.log');
fs.writeFileSync(logger, `#!/bin/sh\n/usr/bin/python3 -c 'import sys,json,time;x=json.load(sys.stdin);print(int(time.time()*1000),json.dumps({k:x.get(k) for k in("hook_event_name","agent_id","tool_name","source","reason","stop_hook_active") if x.get(k) is not None}))' >> ${LOG}\nexit 0\n`, { mode: 0o755 });
fs.writeFileSync(path.join(cfg, 'settings.json'), '{}');
await run(['guard', 'install', '--settings', path.join(cfg, 'settings.json')]);
const set = JSON.parse(fs.readFileSync(path.join(cfg, 'settings.json'), 'utf8'));
for (const e of ['PreToolUse', 'Stop', 'SubagentStop', 'SubagentStart', 'SessionStart', 'SessionEnd', 'UserPromptSubmit']) (set.hooks[e] ||= []).push({ hooks: [{ type: 'command', command: logger, timeout: 5 }] });
fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify(set));
const guard = spawn(process.execPath, [BIN, 'guard', 'serve'], { env: dibs, stdio: 'ignore' });
for (let i = 0; i < 100 && !fs.existsSync(path.join(D, 'dibs', 'guard.sock')); i++) await wait(50);
let turns = 0, claude;
function start(name, ...more) {
  turns = 0;
  claude = spawn(path.join(os.homedir(), '.local', 'bin', 'claude'), ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions', '-n', name, ...more],
    { cwd: path.join(D, 'work'), env: { ...dibs, CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_ENTRYPOINT: 't3-code', ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}`, ANTHROPIC_API_KEY: 'sk-ant-local-test-000000000000000000' } });
  let buf = ''; claude.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { if (JSON.parse(l).type === 'result') turns++; } catch {} } });
  claude.gone = new Promise(r => claude.on('exit', r));
}
const say = text => claude.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`);
const until = async (f, ms = 15000) => { for (const t = performance.now(); performance.now() - t < ms;) { if (f()) return true; await wait(10); } return false; };
const tell = (to, text) => run(['tell', to, text], { ...dibs, DIBS_AGENT: 'other', DIBS_OWNER: '' });
const msg = text => JSON.parse(fs.readFileSync(path.join(D, 'dibs', 'messages.json'), 'utf8')).messages.find(m => m.text === text);
const seen = text => asked.some(a => a.main && a.last.includes(text));
const near = t => fs.readFileSync(LOG, 'utf8').trim().split('\n').map(l => [Number(l.slice(0, 13)) - t, l.slice(14)]).filter(x => Math.abs(x[0]) < 1500).map(x => `      ${x[0]} ms ${x[1]}`).join('\n');
let lost = 0; const via = {};
try {
  if (mode === 'moments') {
    start('sleepy'); say('Say only: ready'); await until(() => turns === 1); await wait(500);
    for (let i = 0; i < N; i++) {
      await tell('sleepy', `ping ${i}`); const off = Math.round(Math.random() * 1600); await wait(off); await tell('sleepy', `word ${i} end`);
      const ok = await until(() => seen(`word ${i} end`), 6000), m = msg(`word ${i} end`); via[m.via || m.state] = (via[m.via || m.state] || 0) + 1;
      if (!ok) { lost++; console.log(`LOST word ${i}, sent ${off} ms after the ping: ${m.state} ${m.via}\n${near(m.deliveredAt || m.at)}`); }
      await wait(250);
    }
  } else for (let i = 0; i < N; i++) {
    const name = `short-${i}`; start(name); say('Say only: ready'); await until(() => turns === 1); await wait(300);
    await tell(name, `ping ${i}`); await until(() => asked.some(a => a.last.includes(`ping ${i}`)));
    // As T3 does with a helper that's done: its input is closed as its turn ends, a message arriving around then.
    const done = until(() => turns === 2, 8000), off = Math.round(Math.random() * 900); const sent = wait(off).then(() => tell(name, `word ${i} end`));
    await done; await wait(Math.random() * 150); claude.stdin.end(); await Promise.race([claude.gone, wait(4000)]); claude.kill('SIGKILL'); await sent;
    await until(() => seen(`word ${i} end`) || msg(`word ${i} end`)?.state === 'queued' && !guard.late, 200); await wait(3200);
    let m = msg(`word ${i} end`), ok = seen(`word ${i} end`);
    if (m?.state === 'queued') {
      const told = JSON.parse(fs.readFileSync(path.join(D, 'dibs', 'messages.json'), 'utf8')).messages.some(x => /its session closed just as it came/.test(x.text) && x.text.includes(`word ${i} end`));
      const first = asked.length; start(name, '--resume', m.session); say('carry on'); await until(() => seen(`word ${i} end`), 9000); await wait(400);
      const times = asked.slice(first).filter(a => a.main && a.last.includes(`word ${i} end`)).length; ok = times > 0;
      claude.kill('SIGKILL'); await wait(200); m = { ...m, state: `back in line, writer ${told ? 'told' : 'NOT told'}, ${ok ? `read ${times}x when opened again` : 'NOT read when opened again'}`, via: '' };
    }
    const k = m ? `${m.state}${m.via ? ` ${m.via}` : ''}${ok ? '' : ', not seen'}` : 'never sent'; via[k] = (via[k] || 0) + 1;
    if (!ok || / NOT /.test(m?.state)) { lost++; console.log(`LOST word ${i}, sent ${off} ms in: ${m.via}\n${near(m.deliveredAt || m.at)}`); }
  }
  console.log(`${mode}: ${N} messages, ${lost} lost;`, JSON.stringify(via));
} finally { claude.kill('SIGKILL'); guard.kill(); model.close(); model.closeAllConnections(); await wait(300); fs.rmSync(D, { recursive: true, force: true }); }
process.exit(lost ? 1 : 0);
