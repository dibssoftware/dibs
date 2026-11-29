// dibs council: one question put to several agents at once, each with its own
// voice (a named system prompt) on its own model, then combined so the places
// they disagree stay visible. Three methods (docs/council.md says when each pays):
//   merge     everyone answers blind, then one judge writes AGREED / SPLIT / ANSWER
//   critique  everyone answers blind, reads the others' answers, answers again; then the judge
//   debate    a thread in rounds: posts reply to posts and vote on them; then a judge
// Each call is a headless agent (claude -p, codex exec, opencode run, or any CLI
// council.json names) run through `dibs run quota:council`, so a loop of councils
// waits on the bucket instead of spending the account's limits, and every call is
// a dibs job: on the board, killed with its tree when the council is.
//
// --live <agent> also asks agent sessions already working here, with dibs tell.
// They answer with dibs council reply <id> "...". They take part in the first
// round only: asking a busy agent once already costs it its focus.
//
// Runs are kept in ~/.dibs/council/<id>.json, rewritten as the run goes, so
// dibs council show <id> works while one is still running. Only the council
// process writes it; live replies go in <id>.replies.jsonl, one appended line each.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { HOME } from './config.mjs';
import { actor } from './owner.mjs';
import { identity } from './proc.mjs';
import { bold, dim, wrap } from './style.mjs';
import { die, now, dur, ms, sleep } from './util.mjs';
import { jsonLines } from './durable.mjs';

const DIR = path.join(HOME, 'council');
export const FILE = path.join(HOME, 'council.json');
const DIBS = path.join(import.meta.dirname, '..', 'bin', 'dibs.mjs');
// The newest runs kept; older ones are deleted when a new one starts. A run is a few dozen KB.
const KEEP = 100;
// An answer longer than this is cut before it goes into another agent's prompt:
// four voices over three rounds would otherwise make the judge's prompt huge.
const QUOTE_MAX = 3000;
// The default seats when --voices isn't given.
const DEFAULT_VOICES = ['skeptic', 'builder', 'user'];
// How often a council waiting on live agents looks for their replies.
const REPLY_POLL = 1000;

// Every voice gets this after its own prompt. The POSITION line is what the
// summary shows for each voice, in its own words, so a judge that smooths the
// answers over can't hide a disagreement.
const SHARED = 'You are one of several advisers answering the same question independently. Give your own answer, not a balanced survey. '
  + 'If the question is about code in the current folder, read the code before answering. Under 250 words. '
  + 'End with one line: POSITION: <your answer in one sentence>.';

// Written to ~/.dibs/council.json on first use, for the person to edit. Keys left out of
// that file come from here, so a dibs update can add an agent without touching it.
export const DEFAULTS = {
  voices: {
    skeptic: 'You look for why this is wrong or will fail. Name the specific case that breaks it and what that costs. If it holds up, say so plainly.',
    builder: 'You would build and maintain this. Favor the smallest change that works today. Name files, commands and steps, and call out work nobody needs.',
    user: 'You are the person who uses this every day and never reads the docs. Judge it by what they see, type and wait for, and name the moment it confuses or annoys them.',
    contrarian: 'Make the strongest case for the option the others are most likely to dismiss. Argue it honestly; drop it only if it really fails.',
    outsider: 'You know nothing of how this project does things. Say what someone from outside would expect, and how other tools handle it.',
    plain: '',
  },
  // How to run each agent. {system} is the voice's prompt, {out} a file the agent writes its
  // answer to, {model} the model after agent: in --via. The question goes last, or where {prompt} is.
  // system "inline": the agent has no system prompt flag, so the voice goes before the question.
  // read "claude-json": stdout is claude's --output-format json, with the cost and tokens.
  agents: {
    // No MCP servers, skills or settings files: with them one "say ok" cost 245,000 tokens of the
    // person's own context (2026-11-25); without, 3,500. Read-only tools: a voice advises, never edits.
    claude: { cmd: ['claude', '-p', '--no-session-persistence', '--strict-mcp-config', '--disable-slash-commands', '--setting-sources', '',
      '--tools', 'Read,Grep,Glob', '--output-format', 'json', '--append-system-prompt', '{system}'], model: ['--model', '{model}'], read: 'claude-json' },
    codex: { cmd: ['codex', 'exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '--color', 'never', '-o', '{out}'],
      model: ['-m', '{model}'], system: 'inline' },
    opencode: { cmd: ['opencode', 'run'], model: ['-m', '{model}'], system: 'inline' },
  },
};

const MODES = ['merge', 'critique', 'debate'];
const HELP = `dibs council "question" [flags]   ask several agents at once and combine their answers
  --voices skeptic,builder,user   which voices (named system prompts in ${FILE}); voice@agent:model pins one
  --via claude,codex              which agents answer, in turn (agent:model picks a model); default claude
  --mode merge|critique|debate    merge: blind answers, then one synthesis (default)
                                  critique: blind answers, each reads the others and answers again, then synthesis
                                  debate: rounds of posts that reply to and vote on each other, then a judge
  --rounds 2                      debate rounds, counting the opening one (1-4)
  --judge claude                  the agent (agent:model) that writes the synthesis or verdict; default the first in --via
  --live <agent>[,<agent>]        also ask agents already working here (dibs tell); they answer once, in the first round
  --live-wait 10m                 how long to wait for them
  --timeout 5m                    stop any one call after this long
  --max-wait 8m                   how long each call may wait for the council budget (quota:council)
  --parallel 4                    calls at once
  --json                          the stored run as JSON
dibs council list [--json]        recent runs
dibs council show <id> [--json]   one run: every answer, round by round, and the result
dibs council voices               the voices and agents, and the file to edit
dibs council reply <id> "..."     a live agent's answer to a council that asked it
Every call is a dibs run quota:council job: 60 an hour unless config.json "quotas" sets "council".
Exit codes: 0 done, 2 bad usage, 127 an agent's CLI isn't installed, 75 the council budget stayed empty
past --max-wait (nothing more ran), 1 no voice answered or the synthesis failed (the answers are kept).`;

export async function council(args) {
  const [sub, ...rest] = args;
  if (!sub || /^(help|-h|--help)$/.test(sub)) return console.log(HELP);
  if (sub === 'list') return list(rest);
  if (sub === 'show') return show(rest);
  if (sub === 'voices') return voices();
  if (sub === 'reply') return reply(rest);
  return ask(parse(args));
}

function parse(args) {
  const o = { words: [], mode: 'merge', rounds: 2, liveWait: ms('10m'), timeout: ms('5m'), parallel: 4 };
  const val = (i, f) => args[i + 1] ?? die(`${f} needs a value. dibs council help`);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--voices') o.voices = val(i, a).split(',').filter(Boolean), i++;
    else if (a === '--via') o.via = val(i, a).split(',').filter(Boolean), i++;
    else if (a === '--mode') o.mode = val(i, a), i++;
    else if (a === '--rounds') o.rounds = Number(val(i, a)), i++;
    else if (a === '--judge') o.judge = val(i, a), i++;
    else if (a === '--live') o.live = val(i, a).split(',').filter(Boolean), i++;
    else if (a === '--live-wait') o.liveWait = ms(val(i, a)), i++;
    else if (a === '--timeout') o.timeout = ms(val(i, a)), i++;
    else if (a === '--max-wait') o.maxWait = val(i, a), i++;
    else if (a === '--parallel') o.parallel = Number(val(i, a)), i++;
    else if (a === '--json') o.json = true;
    else if (a.startsWith('--')) die(`unknown flag ${a}. dibs council help`);
    else o.words.push(a);
  }
  o.question = o.words.join(' ').trim();
  if (!o.question) die('ask what? dibs council "should the cache live in the worker or the coordinator?" (dibs council help)');
  if (!MODES.includes(o.mode)) die(`--mode is one of ${MODES.join(', ')}`);
  if (!(Number.isInteger(o.rounds) && o.rounds >= 1 && o.rounds <= 4)) die('--rounds is 1 to 4');
  if (!(Number.isInteger(o.parallel) && o.parallel >= 1)) die('--parallel is a whole number above 0');
  return o;
}

// The person's file over the defaults, one level deep. Written whole on first use.
export function loadSetup() {
  fs.mkdirSync(HOME, { recursive: true });
  if (!fs.existsSync(FILE)) {
    const tmp = `${FILE}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(DEFAULTS, null, 2) + '\n');
    try { fs.linkSync(tmp, FILE); } catch (e) { if (e.code !== 'EEXIST') throw e; } finally { fs.rmSync(tmp, { force: true }); }
  }
  let c;
  try { c = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { die(`${FILE} isn't valid JSON. Fix it, or delete it to get the defaults back.`); }
  return { voices: { ...DEFAULTS.voices, ...c.voices }, agents: { ...DEFAULTS.agents, ...c.agents } };
}

// "codex:gpt-6" -> { agent: 'codex', model: 'gpt-6' }, checked against the known agents.
function agentOf(spec, setup) {
  const [agent, ...m] = spec.split(':');
  if (!setup.agents[agent]) die(`no agent called ${agent}. Agents: ${Object.keys(setup.agents).join(', ')} (add one in ${FILE})`);
  const cmd = setup.agents[agent].cmd;
  if (!Array.isArray(cmd) || !cmd.length || cmd.some(x => typeof x !== 'string')) die(`agents.${agent}.cmd in ${FILE} is a list of strings, like ["claude", "-p"]`);
  return { agent, model: m.join(':') || null };
}

// Seat i takes voice i and agent i, each list repeating as needed, so two voices on
// three agents makes three seats. voice@agent:model pins a seat's agent.
function seats(o, setup) {
  const via = (o.via || ['claude']).map(v => agentOf(v, setup));
  const vs = o.voices || DEFAULT_VOICES;
  for (const v of vs) {
    const name = v.split('@')[0];
    if (setup.voices[name] == null) die(`no voice called ${name}. Voices: ${Object.keys(setup.voices).join(', ')} (add one in ${FILE})`);
  }
  const n = Math.max(vs.length, via.length);
  const out = [];
  for (let i = 0; i < n; i++) {
    const [voice, pin] = vs[i % vs.length].split('@');
    const { agent, model } = pin ? agentOf(pin, setup) : via[i % via.length];
    const taken = out.filter(s => s.voice === voice).length;
    out.push({ name: taken ? `${voice}-${taken + 1}` : voice, voice, agent, model });
  }
  return out;
}

const runFile = id => path.join(DIR, `${id}.json`);
const repliesFile = id => path.join(DIR, `${id}.replies.jsonl`);
function save(run) {
  const f = runFile(run.id);
  fs.writeFileSync(`${f}.${process.pid}`, JSON.stringify(run, null, 2) + '\n');
  fs.renameSync(`${f}.${process.pid}`, f);
}
function load(id) {
  if (!/^[a-z0-9]+$/.test(id || '')) die('which run? dibs council show <id> (ids: dibs council list)');
  try { return JSON.parse(fs.readFileSync(runFile(id), 'utf8')); } catch { die(`no council run ${id}. Runs: dibs council list`, 1); }
}
function runs() {
  let names = [];
  try { names = fs.readdirSync(DIR).filter(f => /^[a-z0-9]+\.json$/.test(f)); } catch {}
  return names.map(f => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch { return null; } })
    .filter(Boolean).sort((a, b) => b.at - a.at);
}
function prune() {
  for (const r of runs().slice(KEEP)) for (const f of [runFile(r.id), repliesFile(r.id)]) fs.rmSync(f, { force: true });
}

// Whether a command can start, so a missing CLI fails before anything is spent.
function installed(bin) {
  if (process.platform === 'win32') return true;
  if (bin.includes('/')) return fs.existsSync(bin);
  return (process.env.PATH || '').split(path.delimiter).some(d => { try { fs.accessSync(path.join(d, bin), fs.constants.X_OK); return true; } catch { return false; } });
}
// claude is often a shell function or alias, which a spawned process can't see; CLAUDE_BIN names the binary.
const binOf = cmd0 => (cmd0 === 'claude' && process.env.CLAUDE_BIN) || cmd0;

const position = text => {
  // Anywhere on a line: a live agent's reply is often one line typed into a shell.
  const m = [...String(text).matchAll(/\bPOSITION[*_]*:[*_]*\s*(.+)$/gm)].at(-1);
  return m ? m[1].replace(/[*_]+$/, '').trim() : null;
};
const quote = t => (t.length > QUOTE_MAX ? `${t.slice(0, QUOTE_MAX)} [cut]` : t);

let calls = 0;
// One headless agent call as a dibs job. Resolves to what it said and what it cost; never throws.
function call(run, o, setup, seat, system, prompt, label) {
  const ag = setup.agents[seat.agent];
  const out = path.join(os.tmpdir(), `dibs-council-${process.pid}-${++calls}.txt`);
  const fill = list => list.map(x => x.replace(/\{(system|out|model|prompt)\}/g, (_, k) => ({ system, out, model: seat.model, prompt: text })[k] ?? ''));
  const text = ag.system === 'inline' && system ? `${system}\n\n${prompt}` : prompt;
  const argv = [...fill(ag.cmd), ...(seat.model ? fill(ag.model || []) : [])];
  if (!ag.cmd.some(x => x.includes('{prompt}'))) argv.push(text);
  argv[0] = binOf(argv[0]);
  const job = ['run', 'quota:council', '-m', `council ${run.id}: ${label}`, ...(o.maxWait ? ['--max-wait', o.maxWait] : []), '--', ...argv];
  const t0 = now();
  return new Promise(resolve => {
    const p = spawn(process.execPath, [DIBS, ...job], { stdio: ['ignore', 'pipe', 'pipe'] });
    let so = '', se = '', late = false;
    p.stdout.on('data', d => (so += d));
    p.stderr.on('data', d => (se += d));
    const timer = setTimeout(() => { late = true; p.kill('SIGTERM'); }, o.timeout);
    p.on('close', code => {
      clearTimeout(timer);
      const r = { ms: now() - t0, code };
      let answer = so;
      try { answer = fs.readFileSync(out, 'utf8'); fs.rmSync(out, { force: true }); } catch {}
      if (ag.read === 'claude-json') {
        try {
          const j = JSON.parse(so);
          answer = j.is_error ? '' : String(j.result ?? '');
          if (j.is_error) r.error = String(j.result || 'claude said it failed');
          r.cost = j.total_cost_usd;
          const u = j.usage || {};
          r.tokens = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);
        } catch {}
      }
      const used = se.match(/tokens used\s*\n?\s*([\d,]+)/i);
      if (used && r.tokens == null) r.tokens = Number(used[1].replace(/,/g, ''));
      r.text = answer.trim();
      if (late) r.error = `took longer than ${dur(o.timeout)}, so it was stopped (--timeout)`;
      else if (code === 75) r.error = 'waited too long for the council budget (quota:council) and never ran';
      else if (code !== 0 && !r.error) r.error = `exited ${code}: ${(se.trim().split('\n').filter(l => !/^dibs: /.test(l)).at(-1) || se.trim().split('\n').at(-1) || '').slice(0, 300)}`;
      else if (!r.text && !r.error) r.error = 'answered with nothing';
      if (!r.error) r.position = position(r.text);
      resolve(r);
    });
  });
}

async function pool(jobs, n) {
  const out = [];
  let next = 0;
  const worker = async () => { while (next < jobs.length) { const k = next++; out[k] = await jobs[k](); } };
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker));
  return out;
}

const systemOf = (setup, seat) => [setup.voices[seat.voice], `Your name in this discussion is ${seat.name}.`, SHARED].filter(Boolean).join('\n\n');
const answered = r => r && !r.error;

// The other answers, by seat name only: which company made which model stays out,
// so no voice defers to a brand.
const others = (round, me) => round.filter(r => r.seat !== me && answered(r)).map(r => `--- ${r.seat}\n${quote(r.text)}`).join('\n\n');

function judgePrompt(run, round) {
  const answers = round.filter(answered).map(r => `--- ${r.seat}\n${quote(r.text)}`).join('\n\n');
  if (run.mode === 'debate') {
    return `You are judging a debate among advisers. Votes show what the advisers found convincing, not who is right: a lone dissent can be right, and models tend to agree with each other.\n\n`
      + `Question: ${run.question}\n\nThe thread (#n is a post, score is up and down votes):\n${thread(run)}\n\n`
      + 'Write exactly these sections, under 300 words in all:\nVERDICT: the answer, and the two or three reasons that decide it.\n'
      + 'DISSENT: the strongest point against the verdict and who made it. If nobody disagreed, say so.\nOPEN: what fact or test would settle what is still in doubt.';
  }
  return `Several advisers answered the question below independently${run.mode === 'critique' ? ', then read each other and answered again' : ''}. Combine them into one answer. `
    + 'Do not average the answers away: a real disagreement is the most useful thing you can report.\n\n'
    + `Question: ${run.question}\n\nAnswers:\n${answers}\n\n`
    + 'Write exactly these sections, under 300 words in all:\nAGREED: what all or most answers share, one line each.\n'
    + 'SPLIT: each real disagreement: what it turns on, who holds which side, and the best point for each. If there is none, say so.\n'
    + 'ANSWER: your recommendation, and which side of each split it takes and why.';
}

// The debate so far as numbered posts, replies after what they answer, with scores.
function thread(run) {
  return run.posts.map(p => `#${p.n} ${p.seat}${p.reply ? `, replying to #${p.reply}` : ''} (score ${score(p)}):\n${quote(p.text)}`).join('\n\n');
}
const score = p => { const s = (p.up || 0) - (p.down || 0); return s > 0 ? `+${s}` : String(s); };

function debatePrompt(run, seat) {
  return `Question: ${run.question}\n\nThe debate so far:\n${thread(run)}\n\n`
    + 'Write your next post. Answer the post you most disagree with, or the strongest one, and say whether you have changed your mind. '
    + 'Agree only where the argument convinced you. Start with these two lines:\n'
    + 'REPLY: #<the post you answer>\nVOTE: up to two votes like +#2 -#5 (never on your own posts)\nand end with POSITION: <your answer now, in one sentence>.';
}

// Parse a debate post's REPLY and VOTE lines, apply the votes, add it to the thread.
function post(run, seat, round, r) {
  const n = run.posts.length + 1;
  const mine = new Set(run.posts.filter(p => p.seat === seat).map(p => p.n));
  const exists = k => k >= 1 && k < n && !mine.has(k);
  const reply = Number(r.text.match(/^\W*REPLY\W*#?(\d+)/im)?.[1]) || null;
  const p = { n, seat, round, text: r.text.replace(/^\W*(REPLY|VOTE)\b.*$/gim, '').trim(), position: r.position, reply: exists(reply) ? reply : null, up: 0, down: 0 };
  const votes = r.text.match(/^\W*VOTE\b(.*)$/im)?.[1] || '';
  for (const [, sign, k] of votes.matchAll(/([+-])\s*#(\d+)/g)) {
    const target = run.posts.find(x => x.n === Number(k));
    if (target && exists(target.n)) target[sign === '+' ? 'up' : 'down']++;
  }
  run.posts.push(p);
}

async function ask(o) {
  const setup = loadSetup();
  const table = seats(o, setup);
  const judge = agentOf(o.judge || o.via?.[0] || table[0].agent, setup);
  for (const a of new Set([...table.map(s => s.agent), judge.agent])) {
    const bin = binOf(setup.agents[a].cmd[0]);
    if (!installed(bin)) die(`${bin} isn't installed or isn't on PATH, so the ${a} voices can't run. Install it, or leave ${a} out of --via${a === 'claude' ? ' (or set CLAUDE_BIN to its path)' : ''}.`, 127);
  }
  fs.mkdirSync(DIR, { recursive: true });
  prune();
  const id = now().toString(36);
  const run = { id, at: now(), by: actor().name, cwd: process.cwd(), question: o.question, mode: o.mode, rounds: [], posts: [], live: o.live || [],
    seats: table.map(s => ({ ...s, system: systemOf(setup, s) })), judge, state: 'running' };
  save(run);
  process.stderr.write(dim(`council ${id}: ${table.length} voice${table.length === 1 ? '' : 's'}, ${o.mode}${o.live ? `, asking ${o.live.join(', ')}` : ''}. Watch: dibs council show ${id}`, process.stderr) + '\n');
  const live = o.live ? askLive(run, o) : Promise.resolve([]);
  const label = (s, k) => `${s.name} via ${s.agent}${s.model ? `:${s.model}` : ''}, round ${k}`;
  const round = async (k, promptOf) => {
    const done = await pool(table.map(s => () => call(run, o, setup, s, systemOf(setup, s), promptOf(s), label(s, k)).then(r => ({ seat: s.name, ...r }))), o.parallel);
    run.rounds.push(done);
    save(run);
    return done;
  };
  const first = await round(1, () => `Question: ${o.question}`);
  // Live agents answer in the first round, beside the headless ones.
  first.push(...await live);
  for (const s of run.live) if (!table.some(x => x.name === s)) run.seats.push({ name: s, voice: null, agent: 'live', model: null });
  save(run);
  if (o.mode === 'debate') {
    for (const r of first) if (answered(r)) post(run, r.seat, 1, r);
    for (let k = 2; k <= o.rounds; k++) {
      const done = await round(k, s => debatePrompt(run, s.name));
      for (const r of done) if (answered(r)) post(run, r.seat, k, r);
      save(run);
    }
  } else if (o.mode === 'critique') {
    await round(2, s => `Question: ${o.question}\n\nYour first answer:\n${quote(first.find(r => r.seat === s.name)?.text || '(none)')}\n\n`
      + `The other advisers answered:\n${others(first, s.name)}\n\nSay where each is wrong or missing something, then give your final answer. `
      + 'Change your mind only if an argument convinced you, and say which. End with POSITION: <your final answer in one sentence>.');
    // A live agent's first answer stands as its last.
    run.rounds[1].push(...first.filter(r => !table.some(s => s.name === r.seat)));
  }
  const last = run.rounds.at(-1);
  const exitWith = finish => { run.state = finish ? 'done' : 'failed'; run.ms = now() - run.at; save(run); };
  if (!run.rounds.flat().some(answered)) {
    exitWith(false);
    print(run);
    const budget = run.rounds.flat().every(r => r.code === 75);
    die(budget ? 'the council budget (quota:council) stayed empty, so no voice ran. See it on the board: dibs. Run the same council again later.'
      : `no voice answered. What each said: dibs council show ${id}`, budget ? 75 : 1);
  }
  const jseat = { name: 'judge', voice: null, ...judge };
  run.result = { ...await call(run, o, setup, jseat, '', judgePrompt(run, last), `judge via ${judge.agent}`), agent: judge.agent, model: judge.model };
  exitWith(answered(run.result));
  if (o.json) console.log(JSON.stringify(run, null, 2));
  else print(run);
  if (!answered(run.result)) die(`the ${run.mode === 'debate' ? 'judge' : 'synthesis'} failed (${run.result.error}). The answers are kept: dibs council show ${id}`, run.result.code === 75 ? 75 : 1);
}

// Ask each live agent once, with dibs tell, then wait for their replies until --live-wait.
async function askLive(run, o) {
  const asked = [], failed = [];
  const text = `Council question from ${run.by} (dibs council ${run.id}). Answer from what you know of your own work, in under 200 words, `
    + `and don't stop that work for long. End with POSITION: <your answer in one sentence>. Reply with: dibs council reply ${run.id} "your answer"\n\nQuestion: ${run.question}`;
  for (const name of run.live) {
    const r = spawnSync(process.execPath, [DIBS, 'tell', name, text.slice(0, 3900)], { encoding: 'utf8' });
    if (r.status === 0) asked.push(name);
    else failed.push({ seat: name, live: true, error: `couldn't ask it: ${(r.stderr || '').trim().replace(/^dibs: /, '')}` });
  }
  const until = now() + o.liveWait;
  while (asked.length && now() < until && replies(run.id, asked).length < asked.length) await sleep(REPLY_POLL);
  const got = replies(run.id, asked);
  const missing = asked.filter(n => !got.some(g => g.seat === n)).map(n => ({ seat: n, live: true, error: `didn't reply within ${dur(o.liveWait)} (--live-wait)` }));
  return [...failed, ...got, ...missing];
}

// Each asked agent's first reply. A reply signed with another name (a session's name
// can differ from what the person typed) goes to the one agent still unanswered, if only one is.
function replies(id, asked) {
  let lines = [];
  try { lines = jsonLines(fs.readFileSync(repliesFile(id), 'utf8')); } catch {}
  const out = [];
  for (const l of lines) {
    const open = asked.filter(n => !out.some(x => x.seat === n));
    const seat = open.includes(l.who) ? l.who : open.length === 1 ? open[0] : null;
    if (seat) out.push({ seat, live: true, text: l.text, position: position(l.text), from: l.who, ms: l.at - Number.parseInt(id, 36), code: 0 });
  }
  return out;
}

function reply(args) {
  const [id, ...words] = args;
  const text = words.join(' ').trim();
  if (!id || !text) die('dibs council reply <id> "your answer" (the id is in the message that asked you)');
  const run = load(id);
  if (run.state !== 'running') die(`council ${id} has already finished; your answer wasn't added. Its result: dibs council show ${id}`, 1);
  const me = identity();
  fs.appendFileSync(repliesFile(id), JSON.stringify({ who: me.agent || me.who, at: now(), text: text.slice(0, 8000) }) + '\n');
  console.log(`Sent to council ${id}. Back to your own work.`);
}

const seatOf = (run, name) => run.seats.find(s => s.name === name) || { name, agent: '?' };
const who = s => `${s.name} ${dim(`(${s.agent}${s.model ? `:${s.model}` : ''})`)}`;
const cost = run => {
  const all = [...run.rounds.flat().filter(r => !r.live && r.ms != null), run.result].filter(Boolean);
  const usd = all.reduce((a, r) => a + (r.cost || 0), 0);
  const tok = all.reduce((a, r) => a + (r.tokens || 0), 0);
  return `${all.length} calls${tok ? `, ${tok < 1000 ? tok : `${Math.round(tok / 1000)}k`} tokens` : ''}${usd ? `, $${usd.toFixed(2)} on claude` : ''}${run.ms ? `, ${dur(run.ms)}` : ''}`;
};

// The summary: each voice's own last position, then the synthesis or verdict.
function print(run) {
  const out = [bold(`Council ${run.id}: ${run.question}`), dim(`${run.mode}, ${cost(run)}`), ''];
  const firsts = new Map((run.rounds[0] || []).map(r => [r.seat, r]));
  for (const r of run.rounds.at(-1) || []) {
    const s = seatOf(run, r.seat);
    const was = firsts.get(r.seat);
    const moved = run.rounds.length > 1 && answered(was) && answered(r) && was.position && r.position && was.position !== r.position;
    out.push(`${who(s)}: ${answered(r) ? r.position || dim('(no POSITION line) ') + r.text.split('\n')[0].slice(0, 200) : dim(r.error)}`);
    if (moved && run.mode === 'critique') out.push(dim(`  first said: ${was.position}`));
  }
  if (run.mode === 'debate' && run.posts.length) {
    out.push('', bold('Thread'));
    const kids = p => run.posts.filter(x => x.reply === p.n);
    const line = (p, depth) => {
      const pad = '  '.repeat(depth + 1);
      out.push(wrap(`${pad}#${p.n} ${p.seat} ${dim(`[${score(p)}]`)} ${p.position || p.text.split('\n')[0].slice(0, 160)}`, `${pad}  `));
      for (const k of kids(p)) line(k, depth + 1);
    };
    for (const p of run.posts.filter(x => !x.reply)) line(p, 0);
  }
  if (run.result) out.push('', bold(run.mode === 'debate' ? 'Judge' : 'Synthesis') + dim(` (${run.result.agent})`), answered(run.result) ? run.result.text : dim(run.result.error));
  out.push('', dim(`Every answer in full: dibs council show ${run.id}`));
  console.log(out.join('\n'));
}

function show(args) {
  const id = args.find(a => !a.startsWith('-'));
  const run = load(id);
  if (args.includes('--json')) return console.log(JSON.stringify(run, null, 2));
  const out = [bold(`Council ${run.id}: ${run.question}`), dim(`${run.mode}, asked by ${run.by} ${new Date(run.at).toLocaleString()}, ${run.state}, ${cost(run)}`)];
  run.rounds.forEach((round, i) => {
    out.push('', bold(`Round ${i + 1}`));
    for (const r of round) out.push('', `${who(seatOf(run, r.seat))}${r.ms != null ? dim(` ${dur(r.ms)}`) : ''}`, answered(r) ? r.text : dim(r.error));
  });
  if (run.result) out.push('', bold(run.mode === 'debate' ? 'Judge' : 'Synthesis'), answered(run.result) ? run.result.text : dim(run.result.error));
  console.log(out.join('\n'));
}

function list(args) {
  const all = runs();
  if (args.includes('--json')) return console.log(JSON.stringify(all.map(({ id, at, question, mode, state, by }) => ({ id, at, question, mode, state, by }))));
  if (!all.length) return console.log('No council runs yet. dibs council "question" asks one.');
  for (const r of all.slice(0, 20)) console.log(`${r.id}  ${dim(new Date(r.at).toLocaleString())}  ${r.mode}${r.state === 'done' ? '' : ` (${r.state})`}  ${r.question.slice(0, 80)}`);
}

function voices() {
  const s = loadSetup();
  const out = [bold('Voices'), ...Object.entries(s.voices).map(([k, v]) => `  ${k}: ${v || dim('(no prompt: the agent as it is)')}`),
    '', bold('Agents'), ...Object.entries(s.agents).map(([k, a]) => `  ${k}: ${a.cmd.join(' ')}${installed(binOf(a.cmd[0])) ? '' : dim('  (not installed)')}`),
    '', `Edit ${FILE} to add or change them.`];
  console.log(out.join('\n'));
}
