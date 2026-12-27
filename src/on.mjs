// dibs on, dibs off, dibs open: dibs as one thing a person turns on. Under it there are up to six
// processes (src/service.mjs says what each does and why they're apart: one that crashes doesn't take
// the rest with it), and a hook in the person's agent tools. Until 2026-12-25 they installed each by
// name, and setting up a second Mac meant knowing what a relay, a coordinator and a worker are. Now dibs
// starts what it needs when it's needed, and nobody has to have heard of any of them.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { HOME } from './config.mjs';
import { ensureServices, notReady, installedKinds, removeService, canInstall } from './service.mjs';
import { installed, isComplete, guard } from './guard.mjs';
import { remoteConf } from './remote.mjs';
import { load as loadRelay } from './relay.mjs';
import { linked } from './link.mjs';
import { actor, logChange } from './owner.mjs';
import { unpatched } from './nodecheck.mjs';
import { OS } from './platform.mjs';
import { die, sleep } from './util.mjs';

// What was running when they turned dibs off, so on brings back the same.
const WAS = path.join(HOME, 'was-on.json');
// They ran dibs off and connected nothing since. Their page alone (dibs open) isn't turning it on again.
const turnedOff = () => fs.existsSync(WAS) && installedKinds().every(k => k === 'web');
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:|$)/;
const PAGE = `http://127.0.0.1:${process.env.DIBS_WEB_PORT || 7421}/`;

// The parts this machine needs: its page and the hook's fast answer always, the way in from outside
// once something is connected, and the group's two once it's in one. The hook's fast answer listens on
// a socket file, which Windows doesn't have: there the hook answers by itself.
const here = kinds => kinds.filter(k => OS !== 'windows' || k !== 'guard');
export function needed() {
  const r = loadRelay(), rc = remoteConf(() => null), out = here(['web', 'guard']);
  if (Object.keys(r.devices).length || Object.keys(r.accounts).length || r.pairs.length || r.mcp || linked()) out.push('relay');
  if (rc) out.push(...(LOCAL.test(rc.url) ? ['serve', 'worker'] : ['worker']));
  return out;
}

// The hook, for a connection made before anyone ran dibs on: it's what hands agents their messages.
export async function hook() {
  if (canInstall() && !isComplete() && !(actor().agent && turnedOff())) await guard(['install']);
}

const hole = () => { const h = !process.env.DIBS_ALLOW_UNPATCHED && unpatched(); return h ? `${h}. dibs would run on that Node (${process.execPath}): put a fixed one first on your PATH` : null; };

// Starts what a connection needs, for the commands that make one (dibs connect, dibs pair, dibs join).
// Not for an agent once the person has turned dibs off. Returns whether
// they're up, so the caller can say what to do when they aren't: it never ends the command that asked,
// which may already have spent a one-time code.
export async function start(wanted) {
  if (!canInstall()) return false;
  const kinds = here(wanted);
  const have = installedKinds();
  if (actor().agent && turnedOff() && !kinds.every(k => have.includes(k))) return false;
  if (!notReady(kinds).length) return true;
  const h = hole();
  if (h) { console.log(`${h}, then: dibs on`); return false; }
  try { logChange('on', { services: ensureServices(kinds) }); if (!actor().agent && kinds.some(k => k !== 'web')) fs.rmSync(WAS, { force: true }); } catch (e) { console.log(`dibs couldn't set itself to run in the background here: ${e.message}`); return false; }
  return true;
}

// --installed: from install.sh, which leaves dibs off for someone who turned it off. --first: there was no dibs
// here before, so their page opens by itself, which is where the rest of setting up is.
export async function on(args) {
  const first = args.join() === '--installed,--first';
  if (first || args.join() === '--installed') { if (turnedOff()) return console.log('dibs is still off here. Turn it on: dibs on'); args = []; }
  if (args.length) die('dibs on takes nothing else. To connect a phone or another computer: dibs connect');
  const me = actor(), have = installedKinds();
  // An agent may set dibs up, which is how most people get it, but not undo the person's dibs off.
  if (me.agent && !have.length && turnedOff()) die('the person turned dibs off here, so turning it on again is theirs to do: ask them to run dibs on.');
  if (!canInstall()) die('this dibs keeps its files in DIBS_HOME, so it won\'t add itself to your login items. Without DIBS_HOME: dibs on');
  let was = [];
  try { was = JSON.parse(fs.readFileSync(WAS, 'utf8')); } catch {}
  const kinds = me.agent && have.length ? have : here([...new Set([...needed(), ...have, ...(Array.isArray(was) ? was : [])])]);
  const h = notReady(kinds).length && hole();
  if (h) die(`${h} and run this again.`);
  // The hook first: from here on agents take turns, whatever the system says to the rest.
  // One from before an upgrade gets what this version adds.
  if (!isComplete() && (!me.agent || !have.length || installed())) await guard(['install']);
  let fresh;
  try { fresh = ensureServices(kinds); } catch (e) {
    process.exitCode = 1;
    return console.log(`Your agents take turns now, but dibs couldn't set itself to run in the background: ${e.message}
${OS === 'windows' ? '  Open a terminal as administrator and run dibs on again.' : OS === 'linux' ? '  It needs systemd for your user. Without it, keep your page going in a terminal with: dibs web' : '  Try again from a terminal on this Mac\'s own screen: dibs on'}`);
  }
  if (fresh.length) logChange('on', { services: fresh });
  fs.rmSync(WAS, { force: true });
  if (first && !me.agent && screen() && !await openPage()) return console.log('dibs is on, and starts by itself when you log in.\n\nYour page is open in your browser. Connect your phone there.');
  console.log(`dibs is on${fresh.length ? ', and starts by itself when you log in' : ' already'}.

  See your agents                      dibs open
  From your phone or another computer  dibs connect
  Turn it off                          dibs off`);
}

export async function off(args) {
  if (args.length) die('dibs off takes nothing else');
  if (actor().agent) die('turning dibs off is the person\'s to do. To let one job through without waiting, see dibs help run');
  if (!canInstall()) die('this dibs keeps its files in DIBS_HOME, so it isn\'t in your login items');
  const have = installedKinds();
  if (!have.length && !installed()) return console.log('dibs is off already. Turn it on: dibs on');
  // Kept even when it's empty: it's also what says they turned it off (turnedOff()).
  fs.writeFileSync(WAS, JSON.stringify(have));
  for (const k of have) removeService(k, { quiet: true });
  if (installed()) await guard(['remove']);
  logChange('off', { services: have });
  console.log(`dibs is off. Your agents run things straight away now, without taking turns.${have.includes('serve') || have.includes('worker') ? '\nYour other computers can\'t run jobs here until it\'s on again.' : ''}\nEverything it knew is kept. Turn it on: dibs on`);
}

// Whether a browser opened from here is one they see: not from a script, over ssh, or on a Linux box with no desktop.
const screen = () => !!process.env.DIBS_OPEN || (process.stdout.isTTY && !process.env.SSH_CONNECTION && (OS !== 'linux' || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)));

const answers = async () => { try { return (await fetch(PAGE, { signal: AbortSignal.timeout(800) })).ok; } catch { return false; } };

// The page in their browser, signed in: the one-time code goes along in the address, after a #, which
// the browser keeps to itself, and the page uses it up at once (web/app.js).
export async function open(args) {
  if (args.length) die('dibs open takes nothing else');
  if (actor().agent) die('dibs open signs a browser in as the person, so it\'s theirs to run. The same in words: dibs brief');
  const why = await openPage();
  if (why) die(why);
  console.log(`Opened your page (${PAGE}).`);
}
// Returns why it couldn't, or nothing.
async function openPage() {
  if (!await answers()) {
    if (!await start(['web'])) return 'the page isn\'t running. Turn dibs on: dibs on';
    for (let i = 0; i < 40 && !await answers(); i++) await sleep(250);
    if (!await answers()) return 'the page didn\'t start. Why is in ~/.dibs/web.log';
  }
  const { newCode } = await import('./web.mjs');
  const url = `${PAGE}#code=${newCode()}`;
  const [cmd, argv] = process.env.DIBS_OPEN ? [process.env.DIBS_OPEN, [url]] : OS === 'macos' ? ['open', [url]] : OS === 'windows' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  const p = spawn(cmd, argv, { stdio: 'ignore', detached: true });
  p.on('error', () => console.log(`Open this in your browser: ${url}`));
  p.unref();
  await sleep(50);
}
