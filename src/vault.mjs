// dibs secret: credentials an agent can use without ever seeing them. The person stores a value
// once; an agent runs one command with it (dibs secret run NAME -- cmd), where it's $NAME for
// that command alone, and the command's output comes back with the value blanked out. Every use
// is on the record. The values live in the macOS Keychain (through the security CLI), or, where
// there's none, in a file encrypted with AES-256-GCM. What dibs keeps beside them (vault.json)
// is names, rules and the use log, never a value. docs/secrets.md has the threat model.
//
// The one exception to "agents may do anything the person can": approving a use, loosening a
// secret's rules and replacing a stored value are the person's alone. An agent that could hand
// itself a credential would make the whole thing theatre. Agents may still store a new secret,
// tighten the rules, and revoke.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HOME } from './config.mjs';
import { underLock, commit } from './lock.mjs';
import { identity } from './proc.mjs';
import { actor } from './owner.mjs';
import { projectKey } from './files.mjs';
import { event } from './events.mjs';
import { writePrints, readPrints, find, MIN_LEN } from './prints.mjs';
import { die, say, now, dur, clock, fakeFull } from './util.mjs';
import { readJSON } from './durable.mjs';

const FILE = path.join(HOME, 'vault.json');
const LOCK = path.join(HOME, 'vault.lock');
// The values, where there's no Keychain: encrypted, its key kept apart from it.
const STORE = path.join(HOME, 'vault.enc');
// The key sits outside ~/.dibs by default, so a copy of ~/.dibs alone opens nothing.
const KEY = process.env.DIBS_SECRET_KEY || (process.env.DIBS_HOME ? path.join(HOME, 'vault.key') : path.join(os.homedir(), '.config', 'dibs', 'vault.key'));
// A --file secret is written here for one command, and gone when it ends.
const RUNS = path.join(HOME, 'vault-run');
const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dibs.mjs');
const LOCK_WAIT = 5000;
// The use log keeps this many; older ones go first.
const LOG_KEEP = 500;
// How long a use waits for the person to say yes before giving up (exit 75: it didn't run).
const ASK_FOR = 30 * 6e4;
// Exit 78: the use was refused (a rule, or the person said no). Nothing ran.
export const REFUSED = 78;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
// How strict each way of asking is: an agent may move a secret up this list, never down.
const ASK = { never: 0, session: 1, each: 2 };
const DEFAULT_RULES = { projects: [], agents: [], ask: 'session' };

// ---- where the values live ------------------------------------------------------------

const keychain = () => (process.env.DIBS_SECRET_STORE || (process.platform === 'darwin' ? 'keychain' : 'file')) === 'keychain';
const SECURITY = () => process.env.DIBS_SECURITY || '/usr/bin/security';
// A test home's secrets never mix with the real ones.
const SERVICE = process.env.DIBS_HOME ? `dibs secret (${HOME})` : 'dibs secret';

// Stored base64, so reading it back with -w is unambiguous whatever the value holds. The value
// goes in on stdin (security -i), never on a command line another process could read.
function kcSet(name, value) {
  const hex = Buffer.from(Buffer.from(value, 'utf8').toString('base64')).toString('hex');
  const r = spawnSync(SECURITY(), ['-i'], { input: `add-generic-password -U -s "${SERVICE}" -a "${name}" -X ${hex}\n`, encoding: 'utf8' });
  if (r.status !== 0 || /error|fail/i.test(r.stderr || '')) die(`couldn't store ${name} in the Keychain: ${(r.stderr || r.error?.message || '').trim() || `security exited ${r.status}`}`, 1);
}
function kcGet(name) {
  const r = spawnSync(SECURITY(), ['find-generic-password', '-s', SERVICE, '-a', name, '-w'], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  return Buffer.from(r.stdout.trim(), 'base64').toString('utf8');
}
function kcDelete(name) {
  spawnSync(SECURITY(), ['delete-generic-password', '-s', SERVICE, '-a', name], { encoding: 'utf8' });
}

function fileKey() {
  try { const k = Buffer.from(fs.readFileSync(KEY, 'utf8').trim(), 'base64'); if (k.length === 32) return k; } catch {}
  const k = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(KEY), { recursive: true, mode: 0o700 });
  fs.writeFileSync(KEY, k.toString('base64'), { mode: 0o600, flag: 'wx' });
  return k;
}
function fileAll() {
  let box = {};
  try { box = JSON.parse(fs.readFileSync(STORE, 'utf8')); } catch {}
  return box;
}
function fileSet(name, value) {
  const key = fileKey(), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(`dibs-secret ${name}`));
  const box = fileAll();
  if (value == null) delete box[name];
  else box[name] = Buffer.concat([iv, c.update(value, 'utf8'), c.final(), c.getAuthTag()]).toString('base64');
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(`${STORE}.${process.pid}`, JSON.stringify(box), { mode: 0o600 });
  fs.renameSync(`${STORE}.${process.pid}`, STORE);
}
function fileGet(name) {
  const b = fileAll()[name];
  if (!b) return null;
  try {
    const buf = Buffer.from(b, 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', fileKey(), buf.subarray(0, 12));
    d.setAAD(Buffer.from(`dibs-secret ${name}`));
    d.setAuthTag(buf.subarray(buf.length - 16));
    return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]).toString('utf8');
  } catch { return null; }
}

const putValue = (name, value) => (keychain() ? kcSet(name, value) : fileSet(name, value));
const getValue = name => (keychain() ? kcGet(name) : fileGet(name));
const dropValue = name => (keychain() ? kcDelete(name) : fileSet(name, null));

// ---- names, rules and the log ---------------------------------------------------------

function load() {
  try {
    const s = readJSON(FILE);
    return { secrets: s.secrets || {}, approved: s.approved || {}, log: Array.isArray(s.log) ? s.log : [] };
  } catch { return { secrets: {}, approved: {}, log: [] }; }
}
function locked(fn) {
  fs.mkdirSync(HOME, { recursive: true });
  const r = underLock(LOCK, h => {
    const s = load();
    const out = fn(s);
    s.log = s.log.slice(-LOG_KEEP);
    commit(h, FILE, JSON.stringify(s, null, 1), { fake: () => fakeFull('state') });
    return out;
  }, { wait: LOCK_WAIT, files: [FILE] });
  if (!r) die(`${LOCK} stayed locked for ${LOCK_WAIT / 1000} s. Try again in a moment.`, 75);
  return r.out;
}

// The fingerprints the guard and the redaction read, from the values themselves.
function refreshPrints(s) {
  const values = {};
  for (const n of Object.keys(s.secrets)) if (!s.secrets[n].revoked) { const v = getValue(n); if (v != null) values[n] = v; }
  writePrints(values);
}

const list = s => (Array.isArray(s) ? s : []);
// Whether new rules let in anything the old ones didn't.
export function loosens(old, next) {
  const wider = (a, b) => (list(a).length && (!list(b).length || list(b).some(x => !list(a).includes(x))));
  return (ASK[next.ask] ?? 2) < (ASK[old.ask] ?? 2) || wider(old.projects, next.projects) || wider(old.agents, next.agents);
}
const ruleLine = r => [list(r.projects).length ? `projects ${r.projects.join(', ')}` : 'any project',
  list(r.agents).length ? `agents ${r.agents.join(', ')}` : 'any agent',
  { each: 'the person says yes to each use', session: 'the person says yes once per session', never: 'no asking' }[r.ask] || r.ask].join('; ');

// ---- the command ----------------------------------------------------------------------

const HELP = `dibs secret: credentials agents use without seeing them.
  dibs secret set NAME [--file path]            store a value: typed (not shown), piped on stdin, or read from a file. Never on the command line
  dibs secret run NAME[,NAME2] [--file] [-m why] -- <command>
                                                run one command with $NAME set (--file: $NAME is a file holding it, deleted after);
                                                its output comes back with the value blanked. Exit 78: refused, nothing ran
  dibs secret rules NAME [--projects a,b|--any-project] [--agents x,y|--any-agent] [--ask each|session|never]
                                                who may use it, and when the person is asked (default: once per session).
                                                Only the person can loosen them; anyone can tighten
  dibs secret list [--json]                     names, rules and last use (never values)
  dibs secret log [NAME] [-n 20] [--json]       every use: who, when, which command
  dibs secret revoke NAME                       delete the value; anyone may`;

export async function secret(args) {
  const [verb, ...rest] = args;
  if (!verb || /^(help|-h|--help)$/.test(verb)) return console.log(HELP);
  if (verb === 'set') return set(rest);
  if (verb === 'run') return runWith(rest);
  if (verb === 'rules') return rules(rest);
  if (verb === 'list' || verb === 'ls') return show(rest);
  if (verb === 'log') return log(rest);
  if (verb === 'revoke') return revoke(rest);
  die(`dibs secret ${verb}? It's set, run, rules, list, log or revoke.\n${HELP}`);
}

function parseRules(args, from) {
  const r = { ...from, projects: [...list(from.projects)], agents: [...list(from.agents)] };
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i], next = () => args[++i] ?? die(`${a} needs a value`);
    if (a === '--projects') r.projects = next().split(',').map(x => x.trim()).filter(Boolean);
    else if (a === '--any-project') r.projects = [];
    else if (a === '--agents') r.agents = next().split(',').map(x => x.trim()).filter(Boolean);
    else if (a === '--any-agent') r.agents = [];
    else if (a === '--ask') { r.ask = next(); if (!(r.ask in ASK)) die('--ask is each, session or never'); }
    else rest.push(a);
  }
  return { r, rest };
}

// The value, from a file, from stdin when it's piped, or typed at a prompt with nothing shown.
async function readValue(file) {
  if (file) return fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  if (!process.stdin.isTTY) return fs.readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  process.stderr.write('Value (not shown): ');
  process.stdin.setRawMode(true);
  process.stdin.resume();
  let v = '';
  return new Promise(resolve => {
    process.stdin.on('data', d => {
      for (const ch of d.toString('utf8')) {
        if (ch === '\r' || ch === '\n') { process.stdin.setRawMode(false); process.stdin.pause(); process.stderr.write('\n'); return resolve(v); }
        if (ch === '\u0003') { process.stdin.setRawMode(false); process.stderr.write('\n'); process.exit(130); }
        if (ch === '\u007f') v = v.slice(0, -1); else v += ch;
      }
    });
  });
}

async function set(args) {
  let file = null;
  const words = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--file') file = args[++i] ?? die('--file needs a path');
    else if (args[i].startsWith('--')) die(`dibs secret set takes a name and --file, not ${args[i]}. Set rules after: dibs secret rules`);
    else words.push(args[i]);
  }
  const [name, ...extra] = words;
  if (!name || !NAME.test(name)) die('name the secret the way its command reads it, like an environment variable: dibs secret set ASC_KEY');
  // A value typed after the name would sit in the shell's history and the process table.
  if (extra.length) die(`a value never goes on the command line, where history and the process list keep it. Nothing was stored. Pipe it in, type it at the prompt (dibs secret set ${name}), or use --file.`);
  const who = actor();
  // Replacing a value the person stored would point every use of it at a credential an agent chose.
  const replaces = () => { const was = load().secrets[name]; return !!was && !was.revoked; };
  const notYours = () => die(`only the person can replace ${name}'s value. You're an agent (${who.name}): refused, nothing was stored (exit 78). Ask them: dibs question "Replace ${name}?" --needs-you "store the new value: dibs secret set ${name}"`, REFUSED);
  if (who.agent && replaces()) notYours();
  const value = await readValue(file);
  if (!value) die('that value is empty. Nothing was stored.');
  if (who.agent && replaces()) notYours();
  putValue(name, value);
  const fresh = locked(s => {
    const was = s.secrets[name];
    s.secrets[name] = { at: now(), by: who.name, rules: was && !was.revoked ? was.rules : { ...DEFAULT_RULES } };
    refreshPrints(s);
    return !was || was.revoked;
  });
  event({ kind: 'override', act: 'secret set', secret: name, by: who.name, byAgent: who.agent, ...(who.via && { via: who.via }) });
  console.log(`${fresh ? 'Stored' : 'Replaced'} ${name}${keychain() ? ' in the Keychain' : ''}. Use it: dibs secret run ${name} -- <command that reads $${name}>`);
  if (value.length < MIN_LEN) say(`it's under ${MIN_LEN} characters, so dibs can't spot it in commands or output: it would match ordinary text.`);
}

function rules(args) {
  const name = args[0];
  const s0 = load();
  const sec = s0.secrets[name];
  if (!name || !sec || sec.revoked) die(`no secret called ${name || '?'}. See them: dibs secret list`, 1);
  if (args.length === 1) return console.log(`${name}: ${ruleLine(sec.rules)}`);
  const { r, rest } = parseRules(args.slice(1), sec.rules);
  if (rest.length) die(`dibs secret rules ${name} takes --projects, --any-project, --agents, --any-agent and --ask, not ${rest.join(' ')}`);
  const who = actor();
  // An agent widening who may use a credential is the one thing it may not do for the person.
  if (who.agent && loosens(sec.rules, r)) die(`only the person can loosen ${name}'s rules; you may tighten them. Nothing changed. Ask them: dibs question "Let me use ${name} for ..." --needs-you "change ${name}'s rules"`);
  locked(s => { s.secrets[name].rules = r; });
  event({ kind: 'override', act: 'secret rules', secret: name, rules: r, by: who.name, byAgent: who.agent });
  console.log(`${name}: ${ruleLine(r)}`);
}

function revoke(args) {
  const name = args[0];
  if (!name) die('which one? dibs secret revoke NAME');
  const who = actor();
  const had = locked(s => {
    if (!s.secrets[name] || s.secrets[name].revoked) return false;
    dropValue(name);
    Object.assign(s.secrets[name], { revoked: now(), revokedBy: who.name });
    delete s.approved[name];
    refreshPrints(s);
    return true;
  });
  if (!had) die(`no secret called ${name}. See them: dibs secret list`, 1);
  event({ kind: 'override', act: 'secret revoke', secret: name, by: who.name, byAgent: who.agent, ...(who.via && { via: who.via }) });
  console.log(`Revoked ${name}: its value is deleted, and nothing can use it until the person stores it again.`);
}

// What the page and the phone see: names, rules and uses. Never a value.
export function secretsJson() {
  const s = load();
  return {
    secrets: Object.entries(s.secrets).filter(([, x]) => !x.revoked).map(([name, x]) => {
      const uses = s.log.filter(l => l.name === name);
      return { name, at: x.at, by: x.by, rules: x.rules, rule: ruleLine(x.rules), uses: uses.length, last: uses.at(-1) || null };
    }),
    log: s.log.slice(-100).reverse(),
  };
}

function show(args) {
  const j = secretsJson();
  if (args.includes('--json')) return console.log(JSON.stringify(j));
  if (!j.secrets.length) return console.log('No secrets stored. Store one: dibs secret set NAME');
  for (const x of j.secrets) {
    console.log(`${x.name}  stored ${dur(now() - x.at)} ago by ${x.by}; ${x.rule}`);
    console.log(`  ${x.last ? `last used ${dur(now() - x.last.at)} ago by ${x.last.who}${x.last.ok ? '' : ' (refused)'}` : 'never used'}${x.uses > 1 ? `, ${x.uses} uses` : ''}`);
  }
}

function log(args) {
  let name = null, n = 20, json = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-n') n = Number(args[++i]) || 20;
    else if (args[i] === '--json') json = true;
    else name = args[i];
  }
  const rows = load().log.filter(l => !name || l.name === name).slice(-n);
  if (json) return console.log(JSON.stringify(rows));
  if (!rows.length) return console.log(name ? `${name} hasn't been used.` : 'No secret has been used.');
  for (const l of rows) console.log(`${clock(l.at)}  ${l.name}  ${l.who}${l.ok ? '' : ` refused: ${l.why}`}  ${l.cmd}`);
}

// ---- using one --------------------------------------------------------------------------

const sessionKey = id => process.env.CLAUDE_CODE_SESSION_ID || (id.spid ? `${id.spid}:${id.sstart}` : id.who);

// Asks the person with a --needs-you question and waits. True only for the person's own yes:
// an agent's answer doesn't count, so a phone's answer (signed after Face ID) does.
async function personSays(names, who, cmdText, why) {
  const text = `Let ${who} use ${names.join(' and ')} for one command: ${cmdText}`;
  const r = await new Promise(resolve => {
    const p = spawn(process.execPath, [BIN, 'question', text.slice(0, 300), '--options', 'yes,no', '--recommend', 'yes', '-m', why || 'it needs the credential to run this',
      '--needs-you', `approve using ${names.join(' and ')}`, '--wait', '--timeout', `${ASK_FOR / 6e4}m`], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; process.stderr.write(d); });
    p.on('close', code => resolve({ code, out: out.trim(), err }));
  });
  if (r.code === 75) return { wait: true };
  if (r.code !== 0) return { no: 'the question could not be asked' };
  if (/an agent, not the person/.test(r.err)) return { no: 'an agent answered, and only the person can approve a secret' };
  return r.out.toLowerCase() === 'yes' ? { yes: true } : { no: `the person said ${r.out || 'no'}` };
}

function record(entry) {
  try { locked(s => { s.log.push(entry); if (entry.ok && entry.session) { for (const n of entry.names) { s.approved[n] = list(s.approved[n]); if (!s.approved[n].includes(entry.session)) s.approved[n].push(entry.session); s.approved[n] = s.approved[n].slice(-50); } } }); } catch {}
}

// Copies a stream, with every stored value in it blanked. A value can straddle two chunks, so
// the last (longest value - 1) characters wait for the next chunk.
function blanking(input, output, pairs) {
  const values = pairs.map(p => p[1]);
  const hold = Math.max(0, ...values.map(v => v.length)) - 1;
  let buf = '';
  const clean = t => { for (const [n, v] of pairs) t = t.split(v).join(`[secret ${n}]`); return t; };
  input.setEncoding('utf8');
  input.on('data', d => {
    buf += d;
    const cut = Math.max(0, buf.length - hold);
    // Never cut inside a value: if one starts before the cut and runs past it, wait for it whole.
    let safe = cut;
    for (const v of values) for (let at = buf.indexOf(v); at >= 0 && at < cut; at = buf.indexOf(v, at + 1)) if (at + v.length > safe) safe = at + v.length;
    output.write(clean(buf.slice(0, safe)));
    buf = buf.slice(safe);
  });
  return new Promise(resolve => input.on('end', () => { output.write(clean(buf)); resolve(); }));
}

function sweepRuns() {
  try {
    for (const f of fs.readdirSync(RUNS)) {
      const pid = Number(f.split('-')[0]);
      try { process.kill(pid, 0); } catch { fs.rmSync(path.join(RUNS, f), { force: true }); }
    }
  } catch {}
}

async function runWith(args) {
  const dd = args.indexOf('--');
  if (dd < 0 || dd === args.length - 1) die('what should run with it? dibs secret run NAME -- <command>');
  const cmd = args.slice(dd + 1);
  let asFile = false, why = null;
  const words = [];
  const head = args.slice(0, dd);
  for (let i = 0; i < head.length; i++) {
    if (head[i] === '--file') asFile = true;
    else if (head[i] === '-m') why = head[++i] ?? die('-m needs a reason');
    else if (head[i].startsWith('-')) die(`dibs secret run takes --file and -m, not ${head[i]}`);
    else words.push(head[i]);
  }
  const names = [...new Set(words.join(',').split(',').map(x => x.trim()).filter(Boolean))];
  if (!names.length) die('which secret? dibs secret run NAME -- <command>');
  const id = identity();
  const who = actor();
  const project = process.env.DIBS_REPO || projectKey(process.cwd());
  const s = load();
  const cmdText = cmd.join(' ').slice(0, 200);
  const base = { at: now(), names, name: names.join(','), who: who.name, agent: who.agent, project, cmd: cmdText, ...(why && { why: why.slice(0, 200) }) };
  const refuse = (msg, code = REFUSED) => {
    record({ ...base, ok: false, why: msg });
    event({ kind: 'secret', act: 'refused', secret: base.name, who: who.name, cmd: cmdText, why: msg });
    die(`${msg}. Nothing ran.`, code);
  };
  for (const n of names) {
    const sec = s.secrets[n];
    if (!sec || sec.revoked) refuse(`there's no secret called ${n} (dibs secret list)`, 1);
    const r = sec.rules || DEFAULT_RULES;
    if (list(r.projects).length && !r.projects.some(p => p === project || path.basename(project).replace(/\.git$/, '') === p)) refuse(`${n} is only for ${r.projects.join(', ')}, and this is ${project}. The person can add it: dibs secret rules ${n} --projects ...`);
    if (list(r.agents).length && who.agent && !r.agents.includes(id.agent || id.who) && !r.agents.includes(who.name)) refuse(`${n} is only for ${r.agents.join(', ')}. The person can add you: dibs secret rules ${n} --agents ...`);
  }
  // The person running it themselves needs nobody's yes.
  const session = sessionKey(id);
  if (who.agent) {
    const need = names.filter(n => { const a = s.secrets[n].rules?.ask || 'session'; return a === 'each' || (a === 'session' && !list(s.approved[n]).includes(session)); });
    if (need.length) {
      const a = await personSays(need, who.name, cmdText, why);
      if (a.wait) refuse(`no answer from the person in ${ASK_FOR / 6e4} minutes (exit 75: run the same command again to ask again)`, 75);
      if (!a.yes) refuse(`${a.no}`);
    }
  }
  const values = names.map(n => getValue(n));
  const missing = names.filter((n, i) => values[i] == null);
  if (missing.length) refuse(`${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} no value stored on this machine (the Keychain entry is gone?). The person can store it again: dibs secret set ${missing[0]}`, 1);
  const env = { ...process.env, DIBS_SECRET_NAMES: names.join(',') };
  const files = [];
  if (asFile) {
    sweepRuns();
    fs.mkdirSync(RUNS, { recursive: true, mode: 0o700 });
    names.forEach((n, i) => { const f = path.join(RUNS, `${process.pid}-${n}`); fs.writeFileSync(f, values[i], { mode: 0o600 }); files.push(f); env[n] = f; });
  } else names.forEach((n, i) => { env[n] = values[i]; });
  record({ ...base, ok: true, session: who.agent ? session : null });
  event({ kind: 'secret', act: 'used', secret: base.name, who: who.name, cmd: cmdText, project });
  const child = spawn(cmd[0], cmd.slice(1), { env, stdio: ['inherit', 'pipe', 'pipe'] });
  const gone = () => { for (const f of files) fs.rmSync(f, { force: true }); };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { try { child.kill(sig); } catch {} });
  const pairs = names.map((n, i) => [n, values[i]]).filter(([, v]) => v.length);
  const piped = [blanking(child.stdout, process.stdout, pairs), blanking(child.stderr, process.stderr, pairs)];
  const code = await new Promise(resolve => {
    child.on('error', e => { gone(); resolve(e.code === 'ENOENT' ? 127 : 126); say(`couldn't start ${cmd[0]}: ${e.message}`); });
    child.on('close', (c, sig) => resolve(c ?? 128 + (os.constants.signals[sig] || 0)));
  });
  await Promise.all(piped);
  gone();
  process.exit(code);
}

// For the guard and dibs run: whether any stored value is in this text, by name.
export const valuesIn = text => [...new Set(find(text).map(h => h.name))];
export { readPrints };
