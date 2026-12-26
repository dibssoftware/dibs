// dibs connect: the one way to connect anything to dibs on this computer. It asks nothing: it shows one
// code that a phone scans or another computer types, waits, and says who connected. What else a
// connection can be for has a flag. It starts whatever part of dibs the connection needs (src/on.mjs), so
// nobody has to know what a relay, a coordinator or a worker is.
import { randomUUID } from 'node:crypto';
import { die, now, sleep } from './util.mjs';
import { start, hook } from './on.mjs';
import { actor } from './owner.mjs';
import { isCode as isGroupCode } from './trust.mjs';

// A part of dibs just started is up within a second or two. DIBS_LINK_WAIT: less of it, for tests with none to wait for.
const PATIENCE = Number(process.env.DIBS_LINK_WAIT) || 10e3;
const INSTALL = 'curl -fsSL https://dibs.cc/install.sh | sh -s --';
const clockOf = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
// Agents' names on both, for the line that says what to do now.
const NEXT = name => `Agents here and on ${name} can message each other now: dibs tell <agent> "..."`;

// dibs help connect: what one screen doesn't cover, for scripts and the apps.
const FLAGS = `dibs connect                      a code for your phone or another computer. Works once, for 10 minutes
dibs connect <code>               on the other computer: connects the two, wherever each is
dibs connect --list               what's connected. --remove <name or id> disconnects it

What else a connection can be for:
dibs connect --phone [--allow-talk [--no-actions] | --allow-actions] [--for <person>]   a phone, or any browser
  no flag           look, and nothing else
  --allow-actions   also pause, resume, stop and reorder jobs, and change settings such as your hours. No Face ID
  --allow-talk      all of that, and message your agents or answer their questions as you, with Face ID each time (phones only)
  --allow-talk --no-actions   message and answer with Face ID, and nothing else. What plain dibs connect gives a phone
dibs connect --account [--allow-actions]   see all your computers in any browser you sign in with. Run it on each one
dibs connect --machine [--name <name>]     another computer that runs jobs for this one. On that one: dibs connect <its code>
dibs connect --mcp [--allow-actions]       another Claude account
dibs connect --no-actions <id>             stops a paired phone changing jobs`;
export const menu = () => console.log(FLAGS);

// dibs connect. An agent's code only links a computer: a phone it lets in speaks as the person.
async function show() {
  const me = actor().agent;
  const link = await import('./link.mjs'), relay = await import('./relay.mjs');
  const up = await link.ask({ op: 'status' }, 1000) || await start(['web', 'guard', 'relay']);
  if (up) await answering(link);
  await hook();
  // Two of them, so what's typed on the other computer can never let in a phone, whose words are the person's.
  const group = randomUUID();
  const phone = me ? null : relay.newPairing({ talk: true, noAct: true, group });
  const { p, code, ack, connected } = await relay.invite({ links: true, group }, up ? 10e3 : 0);
  if (ack === 'taken') die('app.dibs.cc couldn\'t take a new code just now. Try again: dibs connect', 1);
  const { qr, render } = await import('./qr.mjs');
  if (!connected) console.log('dibs isn\'t reachable from outside yet, so these won\'t work until it is: dibs on\n');
  if (!me) console.log(`On a phone, scan this. It can read and answer your agents, with Face ID each time.\n\n${render(qr(phone.link))}\n`);
  console.log(`On another computer, run:\n\n  dibs connect ${code}\n\nIf dibs isn't on it yet (macOS or Linux):\n\n  ${INSTALL} ${code}\n\nIt works once, until ${clockOf(p.exp)}.`);
  if (!connected) return;
  if (!process.stdout.isTTY && !process.env.DIBS_CONNECT_WAIT) return;
  const had = new Set(relay.devices().map(d => d.id));
  console.log('\nWaiting for it. Ctrl-C stops waiting, and the code still works.');
  const got = await arrived(relay, p, had);
  if (!got) return console.log('Nothing connected, and that code is used up. For a new one: dibs connect');
  if (!got.computer) return console.log(`\n${got.name} is connected.`);
  const name = await link.untilUp(got.id) || got.name;
  console.log(`\n${name} is connected. ${NEXT(name)}`);
}
// The device the link let in, once it's used, or null when it runs out first.
async function arrived(relay, p, had) {
  while (now() < p.exp) {
    if (!relay.load().pairs.some(x => x.pid === p.pid)) return relay.devices().find(d => !had.has(d.id)) || null;
    await sleep(200);
  }
  return null;
}

// Before there's a code to use up. An older dibs still running here (an upgrade not finished) would take a
// computer for a browser that may only look, and couldn't hold the link either.
async function answering(link) {
  for (const t = now(); !await link.ask({ op: 'status' }, 1000); await sleep(200))
    if (now() - t > PATIENCE) die('The part of dibs that keeps computers connected isn\'t answering. Restart it, then run this again: dibs off, dibs on', 1);
}

// dibs connect <code>, on the other computer.
async function use(code) {
  const link = await import('./link.mjs'), relay = await import('./relay.mjs');
  // Before the code is spent: with nothing here to hold the connection, it would be spent for nothing.
  if (!await link.ask({ op: 'status' }, 1000) && !await start(['web', 'guard', 'relay'])) die('dibs isn\'t running in the background here, so it can\'t stay connected. Turn it on, then run this again: dibs on', 1);
  await answering(link);
  await hook();
  let mid;
  try { mid = await link.pairWith(code, { self: relay.keys().mid }); } catch (e) {
    die({ self: 'That\'s this computer\'s own code. Run it on the other one.', unknown: 'No computer has that code open. It works once, for 10 minutes. For a new one, on the other computer: dibs connect',
      wrong: 'That code doesn\'t match. Check the last 8 characters.', 'pair-expired': 'That code was used already, or ran out. For a new one, on the other computer: dibs connect',
      'bad-pair': 'That code is for a phone. For one a computer can use, on the other computer: dibs connect' }[e.code] || `Couldn't connect: ${e.message}`, 1);
  }
  (await import('./owner.mjs')).logChange('connect computer', { id: mid.slice(0, 8) });
  for (const t = now(); !await link.ask({ op: 'dial' }) && now() - t < 10e3;) await sleep(200);
  const name = await link.untilUp(mid);
  if (!name) { console.log('Linked. The other computer isn\'t answering yet; they connect by themselves once it is. Check: dibs connect --list'); process.exit(); }
  console.log(`Connected to ${name}. ${NEXT(name)}`);
  // The pairing's socket is closed but waits half a minute for the relay to say so too: nothing here needs that.
  process.exit();
}

// The accounts this Mac is on and the browsers waiting on it, for the Mac app and the page.
// Never the codes: the person reads those off the browser, which is the point of them.
export async function accountsJson() {
  const r = await import('./relay.mjs');
  return {
    accounts: Object.entries(r.load().accounts).map(([aid, a]) => ({ id: aid.slice(0, 8), email: a.email || null, label: a.label || null, joined: a.joined })),
    waiting: r.waitingApprovals().map(a => ({ id: a.id, account: a.aid.slice(0, 8), label: a.label, expires: a.exp })),
  };
}

// The first computer of a group keeps its list: that part up, and answering, before it's asked for a code.
async function group() {
  const { remoteConf } = await import('./remote.mjs');
  if (remoteConf(() => null) || !await start(['web', 'guard', 'serve', 'worker'])) return;
  for (let i = 0; i < 40 && !remoteConf(() => null); i++) await new Promise(r => setTimeout(r, 250));
}

export async function connect(args) {
  const [first, ...rest] = args;
  const web = () => import('./web.mjs');
  const relay = () => import('./relay.mjs');
  const flags = rest.filter(a => a.startsWith('--'));
  if (!first) return show();
  const { isCode, normCode } = await relay();
  if (!first.startsWith('-') && isCode(normCode(first))) return use(first);
  // The code dibs connect --machine shows: that computer's group, to run each other's jobs.
  if (isGroupCode(first)) return (await import('./remote.mjs')).join({ start: true, res: [first], name: rest[rest.indexOf('--name') + 1] && rest.includes('--name') ? rest[rest.indexOf('--name') + 1] : undefined, at: rest.includes('--at') ? rest[rest.indexOf('--at') + 1] : undefined });
  if (first === '--browser') return (await web()).pair([]);
  if (first === '--phone') { await start(['web', 'guard', 'relay']); return (await web()).pair(['--remote', ...rest]); }
  if (first === '--account') {
    // An account's browsers all share one device key, and a talking key belongs to one phone.
    if (rest.includes('--allow-talk')) die('an account can\'t talk: its browsers share one key, and talking needs a Face ID key on one phone. Pair that phone with dibs connect --phone --allow-talk');
    if (rest.some(a => a !== '--allow-actions')) die('dibs connect --account [--allow-actions]');
    await start(['web', 'guard', 'relay']);
    return (await relay()).pairAccount({ act: rest.includes('--allow-actions') });
  }
  if (first === '--mcp') {
    const r = await relay();
    if (!r.load().mcp) await r.relay(['mcp', 'on']);
    await start(['web', 'guard', 'relay']);
    console.log('');
    return (await web()).pair(flags);
  }
  if (first === '--machine') { await group(); return (await web()).pair(['--machine', ...rest]); }
  if (first === '--list') {
    const link = await import('./link.mjs');
    const links = link.linked() ? (await link.ask({ op: 'status' }))?.links : [];
    if (!links) console.log('Your other computers can\'t be reached: dibs isn\'t running in the background here. dibs on');
    for (const l of links || []) console.log(`${l.name}  ${l.up ? 'connected' : l.gone ? 'disconnected this computer' : 'asleep, offline or dibs is off there'}. ${l.gone ? 'Take it off this list' : 'Disconnect it'}: dibs connect --remove "${l.name}"`);
    return (await web()).pair(['--list'], { connect: true, more: !!links?.length });
  }
  if (first === '--remove') {
    const which = rest[0] || die('remove which? dibs connect --list shows them, or --remove all');
    const link = await import('./link.mjs');
    if (link.linked()) {
      const r = await link.ask({ op: 'remove', which }, 30e3);
      if (!r && which !== 'all') console.log('dibs isn\'t running in the background here, so your other computers weren\'t checked: dibs on');
      if (r?.names?.length) { console.log(`Disconnected ${r.names.join(' and ')}. Agents there can't message yours any more.`); if (which !== 'all') return; }
    }
    const n = (await relay()).removeAccount(which);
    if (n) console.log(`Took this Mac off ${n === 1 ? 'that dibs account' : `${n} dibs accounts`}: its browsers no longer reach it, and it can't approve new ones.`);
    return (await web()).pair(['--revoke', which]);
  }
  if (first === '--no-actions') {
    const r = (await relay()).dropActions(rest[0] || die('which? dibs connect --list shows them: dibs connect --no-actions <id>'));
    if (r.n !== 1) die(r.n ? `${r.n} devices start with ${rest[0]}. Give more of the id (dibs connect --list).` : `No paired phone or browser has the id ${rest[0]} (at least 4 characters). dibs connect --list shows them.`, 1);
    if (!r.had) return console.log(`${r.name} already ${r.level === 'look only' ? 'can only look' : r.level}. Nothing changed.`);
    (await import('./owner.mjs')).logChange('connect no actions', { device: r.id });
    return console.log(`${r.name} can't change jobs or settings any more. Now: ${r.level}. To let it again, pair it again.`);
  }
  if (first === '--accounts') {
    const { accounts, waiting } = await accountsJson();
    if (rest.includes('--json')) return console.log(JSON.stringify({ accounts, waiting }));
    if (!accounts.length) return console.log('This Mac isn\'t on a dibs account. dibs connect --account adds it.\nTo use the account another of your Macs is on, run dibs connect --accounts there: it says which.');
    for (const a of accounts) console.log(`${a.id}  dibs account${a.email ? ` ${a.email}` : ' (its address isn\'t known here: this Mac joined before dibs kept it)'}, joined ${new Date(a.joined).toLocaleString()}`);
    for (const a of waiting) console.log(`${a.id}  ${a.label} is waiting, until ${clockOf(a.expires)}`);
    return;
  }
  if (first === '--refuse') {
    const hit = (await relay()).refuseApproval(rest[0] || die('refuse which? dibs connect --accounts lists the waiting browsers'));
    if (!hit) die('No browser with that id is waiting. dibs connect --accounts lists them.', 1);
    return console.log(`Refused ${hit.label}. It hears so within a few seconds.`);
  }
  if (first === '--approve') {
    const r = await relay();
    const json = rest.includes('--json');
    const code = (rest.find(a => a !== '--json') || '').replace(/\D/g, '');
    if (!code) {
      const w = r.waitingApprovals();
      if (!w.length) return console.log('No browser is waiting for approval. A browser signed in to your dibs account by email shows a 6-digit code when it asks.');
      for (const a of w) console.log(`${a.label} is waiting, until ${clockOf(a.exp)}.`);
      return console.log('\nType the 6-digit code that browser shows: dibs connect --approve <code>. A code that doesn\'t match lets nothing in.');
    }
    if (code.length !== 6) die('the code is the 6 digits the browser shows: dibs connect --approve 123456');
    const hit = r.approve(code);
    if (!hit) die('No waiting browser shows that code. Check the digits on the browser, or ask again from it: codes last 10 minutes.', 1);
    if (hit.stale) die(`That's ${hit.label}'s code, but this Mac's relay connection restarted since it asked, and the key it would send went with it. Ask again from that browser.`, 1);
    if (hit.ambiguous) die(`${hit.ambiguous} waiting browsers show that code, which almost never happens by chance: something between your browser and this Mac may be guessing. Refused them all. Ask again from your browser.`, 1);
    if (json) return console.log(JSON.stringify({ approved: { id: hit.id, label: hit.label, confirm: hit.confirm } }));
    console.log(`Approved ${hit.label}. Now type this code into that browser:\n\n    ${hit.confirm.replace(/(\d{3})(\d{3})/, '$1 $2')}\n`);
    return console.log('It opens your account\'s key only with this code, so a key that didn\'t come from this Mac is never used.');
  }
  die(`unknown ${first}. dibs connect shows a code for a phone or another computer. Also: --phone, --account, --machine, --mcp, --list, --remove <id>, --no-actions <id>, --accounts, --approve <code>, --refuse <id>. A code from another computer goes as it is: dibs connect ABCD-EFGH-JKMN`);
}
