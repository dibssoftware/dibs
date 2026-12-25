// dibs connect: the one way to connect anything to dibs on this computer. At a terminal it asks what,
// and what that may do; each answer has a flag for scripts and for the apps. It starts whatever part of
// dibs the connection needs (src/on.mjs), so nobody has to know what a relay, a coordinator or a worker
// is. dibs connect <code> is the other computer's half.
import readline from 'node:readline';
import { die } from './util.mjs';
import { start } from './on.mjs';
import { isCode } from './trust.mjs';

// [what they'd say, what it does, the flag that does it, the parts it needs]
const PHONE = [
  ['Answer and message your agents', 'Face ID each time. It can\'t touch jobs or settings', ['--phone', '--allow-talk', '--no-actions']],
  ['That, and stop, pause or reorder jobs', 'no Face ID for those, so anyone holding it unlocked can', ['--phone', '--allow-talk']],
  ['Only look', '', ['--phone']],
];
const COMPUTER = [
  ['See both in one place', 'sign in to dibs in your browser, and every computer you add shows up there', ['--account']],
  ['Run each other\'s jobs', 'agents on one can use the other. Only for computers you own', ['--machine']],
];
const CHOICES = [
  ['A phone', 'see and answer your agents from anywhere', PHONE],
  ['Another computer', 'see them all in one place, or let them share work', COMPUTER],
  ['Another Claude account', 'ask that Claude what your agents are doing', ['--mcp']],
];
// Said by the menu when nobody's there to answer it, for agents and scripts.
const FLAGS = `dibs connect --phone [--allow-talk [--no-actions] | --allow-actions] [--for <person>]   a phone, or any browser
  no flag           look, and nothing else
  --allow-actions   also pause, resume, stop and reorder jobs, and change settings such as your hours. No Face ID
  --allow-talk      all of that, and message your agents or answer their questions as you, with Face ID each time (phones only)
  --allow-talk --no-actions   message and answer with Face ID, and nothing else
dibs connect --account [--allow-actions]   see all your computers in any browser you sign in with. Run it on each one
dibs connect --machine [--name <name>]     another computer that shares work with this one. On that one: dibs connect <code>
dibs connect --mcp [--allow-actions]       another Claude account
dibs connect --list                        what's connected. --remove <id> disconnects it, --no-actions <id> stops it changing jobs`;
export const menu = () => console.log(FLAGS);

const clockOf = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const ask = q => new Promise(resolve => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question(q, a => { rl.close(); resolve(a.trim()); });
});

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
  if (!first) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) return menu();
    let list = CHOICES, said = 'What do you want to connect?';
    for (;;) {
      console.log(`${said}\n`);
      list.forEach(([what, why], i) => console.log(`  ${i + 1}  ${what}${why ? `\n     ${why}` : ''}`));
      const pick = list[Number(await ask('\nType a number, or press Enter to stop: ')) - 1];
      if (!pick) return;
      console.log('');
      if (typeof pick[2][0] === 'string') return connect(pick[2]);
      list = pick[2];
      said = list === PHONE ? 'What may the phone do?' : 'What for?';
    }
  }
  // The other computer's half: the code dibs connect showed there.
  if (isCode(first)) return (await import('./remote.mjs')).join({ start: true, res: [first], name: rest[rest.indexOf('--name') + 1] && rest.includes('--name') ? rest[rest.indexOf('--name') + 1] : undefined, at: rest.includes('--at') ? rest[rest.indexOf('--at') + 1] : undefined });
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
  if (first === '--list') return (await web()).pair(['--list']);
  if (first === '--remove') {
    const which = rest[0] || die('remove which? dibs connect --list shows them, or --remove all');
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
  die(`unknown ${first}. dibs connect asks what you want to connect, or: --phone, --account, --machine, --mcp, --list, --remove <id>, --no-actions <id>, --accounts, --approve <code>, --refuse <id>. A code from another computer goes as it is: dibs connect ABCD-EFGH`);
}
