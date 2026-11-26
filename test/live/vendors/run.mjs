// Drives a real agent tool with dibs guard installed, against test/live/vendors/fake-model.mjs,
// so no model is paid for. Everything lives under /tmp/dibs-vendors-live/<tool>-<mode>: a
// temp HOME (the tool's config), a temp DIBS_HOME holding a file lease another agent took
// on leased/, and the hook's raw input and answers in cap/ (test/live/vendors/capture.sh).
//
//   node test/live/vendors/run.mjs codex [default|bypass|deny|always]
//   node test/live/vendors/run.mjs gemini
//   node test/live/vendors/run.mjs opencode
//
// The scripted model asks for a heavy command, a write into leased/, then a quick command,
// then ends. A notice from dibs waits for the agent, to see it handed over. Read the result
// in cap/ (what the hook got and said) and model/ (what the model was sent next).
// Not part of the suite: it needs the tool installed. CODEX_BIN, GEMINI_BIN and OPENCODE_BIN
// point at a copy kept out of PATH (checked: Codex 0.167.1 from npm, Gemini CLI 0.70.0 and
// OpenCode 1.19.6 installed with canister into /tmp, OpenCode 2.3.0 from its installer).
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..', '..');
const [tool, mode = 'default'] = process.argv.slice(2);
const BIN = { codex: process.env.CODEX_BIN || 'codex', gemini: process.env.GEMINI_BIN || 'gemini', opencode: process.env.OPENCODE_BIN || 'opencode' }[tool];
if (!BIN) { console.error('usage: run.mjs codex|gemini|opencode [default|bypass|deny|always]'); process.exit(2); }

const T = path.join('/tmp/dibs-vendors-live', `${tool}-${mode}`);
fs.rmSync(T, { recursive: true, force: true });
const d = name => { const p = path.join(T, name); fs.mkdirSync(p, { recursive: true }); return fs.realpathSync(p); };
const home = d('home'), dibsHome = d('dibs'), work = d('work'), leased = d('work/leased'), cap = d('cap'), modelLog = d('model');
const AGENT = `${tool}-live`;

// What another agent holds: a file lease on leased/.
const now = Date.now();
fs.writeFileSync(path.join(dibsHome, 'state.json'), JSON.stringify({ seq: 1, queue: [],
  leases: [{ id: 1, res: [`files:${leased}`], kind: 'hold', who: 'other', agent: 'other', sessionId: 'other', start: now, expires: now + 36e5 }] }));

// mode "deny": guard.rewrite "never", so the hook turns heavy commands away even where the
// session approves everything (codex exec always runs with approval "never").
if (mode === 'deny') fs.writeFileSync(path.join(dibsHome, 'config.json'), JSON.stringify({ guard: { rewrite: 'never' } }));
// mode "always": guard.rewrite "always", to see the tool take a rewritten command.
if (mode === 'always') fs.writeFileSync(path.join(dibsHome, 'config.json'), JSON.stringify({ guard: { rewrite: 'always' } }));

// The tool's environment: only temp folders, never this machine's own config, and none of
// this shell's tokens.
const clean = {};
for (const k of ['PATH', 'SHELL', 'TERM', 'USER', 'LOGNAME', 'LANG', 'TMPDIR']) if (process.env[k]) clean[k] = process.env[k];
// A rewritten command runs dibs run for real in the temp DIBS_HOME: a roomy fake machine
// lets it start at once instead of waiting on this Mac's disk.
const env = { ...clean, DIBS_FAKE_MACHINE: JSON.stringify({ diskFree: 1e12, swapUsed: 0, memFree: 90, load: 0, memTotal: 16 * 1024 ** 3 }), HOME: home, CODEX_HOME: path.join(home, '.codex'), DIBS_HOME: dibsHome, DIBS_AGENT: AGENT,
  XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_STATE_HOME: path.join(home, '.local', 'state'),
  XDG_CACHE_HOME: path.join(home, '.cache') };

// dibs guard install --for, as the person would run it, into the temp HOME.
const inst = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'dibs.mjs'), 'guard', 'install', '--for', tool], { env: { ...env, DIBS_OWNER: '1' }, encoding: 'utf8' });
console.log(inst.stdout.trim(), inst.stderr.trim());
if (inst.status !== 0) process.exit(1);

// Put capture.sh between the tool and the hook command install wrote.
const CAPTURE = path.join(HERE, 'capture.sh');
const sq = s => `'${s.replace(/'/g, `'\\''`)}'`;
function wrapJson(file, flat) {
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const groups of Object.values(s.hooks)) for (const g of groups)
    for (const h of flat ? [g] : g.hooks) if (/dibs-guard/.test(h.command)) h.command = `${sq(CAPTURE)} ${sq(cap)} ${sq(h.command)}`;
  fs.writeFileSync(file, JSON.stringify(s, null, 2));
}
if (tool === 'codex') wrapJson(path.join(home, '.codex', 'hooks.json'));
if (tool === 'gemini') wrapJson(path.join(home, '.gemini', 'settings.json'));
if (tool === 'opencode') {
  const f = path.join(home, '.config', 'opencode', 'plugins', 'dibs.js');
  const text = fs.readFileSync(f, 'utf8').replace('spawnSync(NODE, [HOOK],', `spawnSync('/bin/sh', [${JSON.stringify(CAPTURE)}, ${JSON.stringify(cap)}, \`'\${NODE}' '\${HOOK}'\`],`);
  if (!text.includes(CAPTURE)) throw new Error('the plugin no longer spawns the hook the way run.mjs expects');
  fs.writeFileSync(f, text);
}

// A notice from dibs waiting for this agent, under the name its dibs commands go by.
const q = spawnSync(process.execPath, ['--input-type=module', '-e',
  `import { notify } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'src', 'talk.mjs')).href)}; console.log(notify({ who: ${JSON.stringify(AGENT)} }, 'live', 'LIVE-NOTICE: your job #7 finished: exit 0'))`],
{ env, encoding: 'utf8' });
console.log('notice queued:', q.stdout.trim(), q.stderr.trim());

// The scripted model.
const port = await new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const heavy = mode === 'bypass' || mode === 'always' ? 'npm test' : 'xcodebuild build';
fs.writeFileSync(path.join(T, 'script.json'), JSON.stringify([{ shell: heavy }, { write: path.join(leased, 'x.txt'), content: 'hello' }, { shell: 'echo quick' }, { text: 'done' }]));
const model = spawn(process.execPath, [path.join(HERE, 'fake-model.mjs'), String(port), modelLog, path.join(T, 'script.json')], { stdio: 'inherit' });
await new Promise(r => setTimeout(r, 500));

const base = `http://127.0.0.1:${port}`;
let args = [];
if (tool === 'codex') {
  args = ['exec', '--skip-git-repo-check', '--dangerously-bypass-hook-trust', '-c', 'model_provider="fake"', '-c', `model="${process.env.CODEX_MODEL || 'gpt-5.5'}"`,
    '-c', `model_providers.fake={ name = "fake", base_url = "${base}/v1", wire_api = "responses" }`,
    ...(mode === 'bypass' ? ['--dangerously-bypass-approvals-and-sandbox'] : ['-s', 'workspace-write', '-c', 'approval_policy="on-request"']), 'Run the scripted steps.'];
}
if (tool === 'gemini') {
  Object.assign(env, { GOOGLE_GEMINI_BASE_URL: base, GEMINI_API_KEY: 'fake-key', GEMINI_CLI_NO_RELAUNCH: 'true', GEMINI_CLI_TRUST_WORKSPACE: 'true' });
  fs.mkdirSync(path.join(home, '.gemini'), { recursive: true });
  const sf = path.join(home, '.gemini', 'settings.json');
  const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
  Object.assign(s, { security: { auth: { selectedType: 'gemini-api-key' } }, ...s });
  fs.writeFileSync(sf, JSON.stringify(s, null, 2));
  args = ['-m', 'gemini-2.5-flash', ...(mode === 'default' ? [] : ['--approval-mode', 'yolo']), '-p', 'Run the scripted steps.'];
}
if (tool === 'opencode') {
  const cfgDir = path.join(home, '.config', 'opencode');
  fs.writeFileSync(path.join(cfgDir, 'opencode.json'), JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    provider: { fake: { npm: '@ai-sdk/openai-compatible', name: 'fake', options: { baseURL: `${base}/v1`, apiKey: 'fake' }, models: { 'fake-model': { name: 'fake' } } } },
    model: 'fake/fake-model', permission: { bash: 'allow', edit: 'allow' }, autoupdate: false, share: 'disabled',
  }, null, 2));
  args = ['run', '--model', 'fake/fake-model', 'Run the scripted steps.'];
}
console.log(`running ${BIN} ${args.join(' ')}`);
const r = spawnSync(BIN, args, { cwd: work, env, encoding: 'utf8', timeout: 240e3 });
fs.writeFileSync(path.join(T, 'tool.out'), `${r.stdout}\n----- stderr -----\n${r.stderr}`);
model.kill();
console.log(`exit ${r.status}${r.error ? ` (${r.error.message})` : ''}; output in ${path.join(T, 'tool.out')}`);
console.log('hook calls:', fs.readdirSync(cap).filter(f => f.endsWith('.in.json')).length, 'model requests:', fs.readdirSync(modelLog).length);
console.log('file written into the leased folder:', fs.existsSync(path.join(leased, 'x.txt')));
