// More than one person. Until someone runs dibs people add twice, dibs knows one person, "the
// person", and nothing here changes a word it says. With two or more in config.json's "people",
// dibs knows them by name: which agents are whose, whose phone a question buzzes, who answered
// it and who a message came from.
//
//   "people": { "sam": { "users": ["sam"], "devices": ["<paired device id>"], "hours": {...}, "notify": "all" } }
//
// An agent's owner, first match wins: DIBS_PERSON in its environment (two people on one macOS
// account each export their own), the project's .dibs.json ("owner": "sam", or "owners":
// {"ios-app": "sam"} in a folder above several repos), the macOS user running it, and with one
// person configured, that person. A person typing a command is known by DIBS_PERSON (the page
// sets it from the paired phone a call came through) or their macOS user; a project's owner says
// nothing about who's typing.
//
// Read without a lock, straight from config.json: actor() calls this on every change it records,
// and loadConfig() would die on a config another field broke.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { paths } from './config.mjs';
import { rulesAbove } from './trust.mjs';

export const NOTIFY = ['all', 'asks', 'off'];
// Words that already mean something where a person's name goes (dibs tell, dibs say --to).
const RESERVED = new Set(['person', 'people', 'everyone', 'all', 'desk', 'me', 'nobody', 'someone']);
const NAME = /^[A-Za-z][\w.-]{0,31}$/;

export function readPeople(file = paths.config) {
  try {
    const p = JSON.parse(fs.readFileSync(file, 'utf8')).people;
    return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  } catch { return {}; }
}

// Two or more: the only time names show.
export const several = (p = readPeople()) => Object.keys(p).length > 1;
export const find = (p, name) => (name ? Object.keys(p).find(k => k.toLowerCase() === String(name).toLowerCase()) || null : null);

export function checkName(name, p) {
  if (!NAME.test(name || '')) return `a person's name is a word of letters, digits, dots, dashes and underscores, starting with a letter: dibs people add sam. Not "${name}".`;
  if (RESERVED.has(name.toLowerCase())) return `"${name}" already means something to dibs (dibs say --to person, dibs tell --all). Pick another name.`;
  if (find(p, name)) return `${find(p, name)} is already here. Change them: dibs people set ${find(p, name)} ...`;
  return null;
}

export function macUser() {
  try { return os.userInfo().username; } catch { return process.env.USER || null; }
}
const byUser = (p, user) => Object.keys(p).find(k => Array.isArray(p[k].users) && p[k].users.includes(user)) || null;
export const byDevice = (p, did) => (did ? Object.keys(p).find(k => Array.isArray(p[k].devices) && p[k].devices.includes(did)) || null : null);
const only = p => (Object.keys(p).length === 1 ? Object.keys(p)[0] : null);

// The project's named owner for a folder: the nearest .dibs.json that names one. A name nobody
// here goes by (the repo is shared with people on other machines) is passed over.
export function projectOwner(cwd, p) {
  for (const f of rulesAbove(cwd)) {
    let r;
    try { r = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
    const dir = path.dirname(f);
    if (r.owners && typeof r.owners === 'object') {
      for (const [sub, who] of Object.entries(r.owners)) {
        const root = path.resolve(dir, sub);
        const rel = path.relative(root, path.resolve(cwd));
        if (!rel.startsWith('..') && !path.isAbsolute(rel) && find(p, who)) return { name: find(p, who), why: `${f} names ${who} for ${sub}` };
      }
    }
    if (typeof r.owner === 'string' && find(p, r.owner)) return { name: find(p, r.owner), why: `${f} names ${r.owner}` };
  }
  return null;
}

// Whose agent this is: { name, why }, or null when dibs can't tell.
export function ownerOf({ cwd = process.cwd(), env = process.env, p = readPeople(), user = macUser() } = {}) {
  const set = find(p, env.DIBS_PERSON);
  if (set) return { name: set, why: `DIBS_PERSON is ${env.DIBS_PERSON}` };
  const proj = projectOwner(cwd, p);
  if (proj) return proj;
  const u = byUser(p, user);
  if (u) return { name: u, why: `macOS user ${user} is ${u}'s` };
  if (only(p)) return { name: only(p), why: 'the only person here' };
  return null;
}

// Which person is typing (not an agent): { name, why }, or null.
export function personOf({ env = process.env, p = readPeople(), user = macUser() } = {}) {
  const set = find(p, env.DIBS_PERSON);
  if (set) return { name: set, why: `DIBS_PERSON is ${env.DIBS_PERSON}` };
  const u = byUser(p, user);
  if (u) return { name: u, why: `macOS user ${user} is ${u}'s` };
  if (only(p)) return { name: only(p), why: 'the only person here' };
  return null;
}

// A person's hours, or everyone's (dibs hours) when they set none: a config-shaped object for offHours().
export const hoursCfg = (cfg, name, p = readPeople()) => {
  const h = name && p[name]?.hours;
  return h ? { ...cfg, hours: h } : cfg;
};

// A phone paired for a person (dibs connect --phone --for sam) is theirs from its first connection.
// Taken from whoever had it; nothing happens if that person was removed meanwhile.
export function giveDevice(name, did) {
  const p = readPeople();
  const who = find(p, name);
  if (!who) return false;
  for (const k of Object.keys(p)) p[k] = { ...p[k], devices: (p[k].devices || []).filter(d => d !== did) };
  p[who].devices.push(did);
  writePeople(p);
  return true;
}

function writePeople(p) {
  const c = JSON.parse(fs.readFileSync(paths.config, 'utf8'));
  c.people = p;
  const tmp = `${paths.config}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n');
  fs.renameSync(tmp, paths.config);
}

const USE = 'dibs people [--json] | add <name> | set <name> | remove <name> | me [--json]. add and set take --user <macOS user>, --device <paired device id>, --hours 09:00-18:00|off, --notify all|asks|off; set also --forget-user, --forget-device';

function parseFlags(args, die) {
  const o = { users: [], devices: [], forgetUsers: [], forgetDevices: [], words: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i], next = () => args[++i] ?? die(`${a} needs a value. ${USE}`);
    if (a === '--user') o.users.push(next());
    else if (a === '--device') o.devices.push(next());
    else if (a === '--forget-user') o.forgetUsers.push(next());
    else if (a === '--forget-device') o.forgetDevices.push(next());
    else if (a === '--hours') o.hours = next();
    else if (a === '--notify') { o.notify = next(); if (!NOTIFY.includes(o.notify)) die(`--notify is all (questions, notes, finished and stuck tasks), asks (only questions that need them) or off, not ${o.notify}`); }
    else if (a === '--json') o.json = true;
    else if (a.startsWith('-')) die(`unknown flag ${a}. ${USE}`);
    else o.words.push(a);
  }
  return o;
}

const userText = x => (x.users?.length ? `macOS user ${x.users.join(', ')}` : 'no macOS user (DIBS_PERSON or a project\'s .dibs.json only)');
const notifyText = x => ({ all: 'everything', asks: 'questions only', off: 'no notifications' }[x.notify || 'all']);

// dibs people: who's here, and whose agents are whose.
export async function peopleCmd(args) {
  const { die, say } = await import('./util.mjs');
  const { logChange, actor } = await import('./owner.mjs');
  const [verb, ...rest] = args;
  const o = parseFlags(verb && !verb.startsWith('-') ? rest : args, die);
  let p = readPeople();
  if (!verb || verb.startsWith('-')) return list(p, o, actor);
  if (verb === 'me') return me(p, o, actor);
  const name = o.words[0] || die(`which person? ${USE}`);
  if (o.words.length > 1) die(`one name at a time, not ${o.words.join(' ')}. ${USE}`);
  if (verb === 'add') {
    const bad = checkName(name, p);
    if (bad) die(bad);
    // The first person is usually whoever is setting dibs up, at their own Mac.
    const users = o.users.length || Object.keys(p).length ? o.users : [macUser()].filter(Boolean);
    p = { ...p, [name]: { users: [], devices: [], hours: null, notify: 'all', added: Date.now() } };
    await change(p, name, { ...o, users }, die);
    writePeople(p);
    logChange('people add', { person: name });
    console.log(`Added ${name}: ${userText(p[name])}${p[name].devices.length ? `, ${p[name].devices.length} paired device${p[name].devices.length > 1 ? 's' : ''}` : ''}.`);
    if (Object.keys(p).length === 2) say('two people now: dibs names who asked, answered and sent each message, and sends each question to its agent\'s owner. dibs people lists them.');
    else if (Object.keys(p).length === 1) say('one person: dibs still says "the person" everywhere. A second (dibs people add <name>) is when names start to show.');
    return;
  }
  const who = find(p, name) || die(`nobody called ${name} here. ${Object.keys(p).length ? `People: ${Object.keys(p).join(', ')}` : 'Add them: dibs people add ' + name}`, 1);
  if (verb === 'remove') {
    const { [who]: gone, ...left } = p;
    writePeople(left);
    logChange('people remove', { person: who });
    return console.log(`Removed ${who}. Their agents' questions go to ${Object.keys(left).length === 1 ? Object.keys(left)[0] : 'whoever answers'} now.`);
  }
  if (verb === 'set') {
    p = { ...p, [who]: { ...p[who] } };
    await change(p, who, o, die);
    writePeople(p);
    logChange('people set', { person: who });
    return list(p, { json: false }, actor, who);
  }
  die(`unknown ${verb}. ${USE}`);
}

// Apply add's and set's flags to p[name], in place.
async function change(p, name, o, die) {
  const x = p[name];
  x.users = [...new Set([...(x.users || []).filter(u => !o.forgetUsers.includes(u)), ...o.users])];
  for (const u of o.users) {
    const other = byUser(p, u);
    if (other && other !== name) die(`macOS user ${u} is ${other}'s already: dibs people set ${other} --forget-user ${u}, then try again. Nothing was changed.`);
  }
  if (o.devices.length || o.forgetDevices.length) {
    const { devices } = await import('./relay.mjs');
    const all = devices();
    const pick = id => {
      const hits = all.filter(d => d.id.startsWith(id));
      if (hits.length !== 1) die(`${hits.length ? `${hits.length} paired devices start with ${id}` : `no paired device starts with ${id}`}. Their ids: dibs connect --list. Nothing was changed.`);
      return hits[0].id;
    };
    const add = o.devices.map(pick), forget = new Set(o.forgetDevices.map(id => (x.devices || []).find(d => d.startsWith(id)) || pick(id)));
    // A phone is one person's: giving it to someone takes it from whoever had it.
    for (const k of Object.keys(p)) if (k !== name && p[k].devices?.some(d => add.includes(d))) p[k] = { ...p[k], devices: p[k].devices.filter(d => !add.includes(d)) };
    x.devices = [...new Set([...(x.devices || []).filter(d => !forget.has(d)), ...add])];
  }
  if (o.hours != null) {
    const { parseHours } = await import('./questions.mjs');
    const h = parseHours(o.hours);
    if (h == null) die(`can't read hours "${o.hours}". Use --hours 09:00-18:00, or --hours off for everyone's (dibs hours)`);
    x.hours = h || null;
  }
  if (o.notify) x.notify = o.notify;
}

function list(p, o, actor, only = null) {
  const names = only ? [only] : Object.keys(p);
  const you = actor();
  if (o.json) return console.log(JSON.stringify({ people: names.map(n => ({ name: n, users: p[n].users || [], devices: p[n].devices || [], hours: p[n].hours || null, notify: p[n].notify || 'all' })), you: you.agent ? null : you.person ?? personOf({ p })?.name ?? null }));
  if (!names.length) return console.log('Nobody is named here, so dibs speaks of "the person". Two people sharing this Mac: dibs people add <name> for each.');
  if (!only) console.log(names.length === 1 ? `1 person, ${names[0]}: dibs still says "the person" everywhere until there are two.` : `${names.length} people. Each agent's questions go to its owner, and messages say who sent them.`);
  for (const n of names) {
    const x = p[n];
    const hours = x.hours ? `hours ${x.hours.start} to ${x.hours.end}` : 'everyone\'s hours';
    const ds = x.devices || [];
    const devices = ds.length ? `paired device${ds.length > 1 ? 's' : ''} ${ds.map(d => d.slice(0, 8)).join(', ')}` : 'no paired device';
    console.log(`  ${n.padEnd(12)} ${userText(x)}, ${devices}, ${hours}, ${notifyText(x)}`);
  }
}

function me(p, o, actor) {
  const a = actor();
  const r = a.agent ? ownerOf({ p }) : personOf({ p });
  if (o.json) return console.log(JSON.stringify({ agent: a.agent, person: r?.name || null, why: r?.why || null, several: several(p) }));
  if (!Object.keys(p).length) return console.log(a.agent ? 'You work for the person: nobody else is named here.' : 'You\'re the person: nobody else is named here.');
  if (!r) return console.log(`dibs can't tell ${a.agent ? 'whose agent you are' : 'who you are'}. ${a.agent ? 'Your questions reach everyone.' : ''} Set DIBS_PERSON=<name>, or dibs people set <name> --user ${macUser()}. People: ${Object.keys(p).join(', ')}`);
  console.log(a.agent ? `You work for ${r.name} (${r.why}).` : `You're ${r.name} (${r.why}).`);
}
