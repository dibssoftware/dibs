// dibs connect: one front door for everything that connects to dibs on this Mac. With no
// arguments it explains the choices (and on a terminal, asks which); each choice runs the flow
// that already exists for it. dibs pair stays as it was, an alias for the code flows.
import readline from 'node:readline';
import { die } from './util.mjs';

const CHOICES = [
  ['browser', 'this browser', 'see this Mac at http://127.0.0.1:7421', 'dibs connect --browser'],
  ['phone', 'a phone or another browser', 'see this Mac from it, anywhere', 'dibs connect --phone [--allow-actions | --allow-talk [--no-actions]] [--for <person>]'],
  ['account', 'your dibs account', 'see all your Macs in any browser you sign in with. Run it once on each Mac', 'dibs connect --account [--allow-actions]'],
  ['mcp', 'another Claude account', 'ask that Claude what your agents are doing', 'dibs connect --mcp [--allow-actions]'],
  ['machine', 'another machine', 'share work: agents on either one can run jobs on the other', 'dibs connect --machine [--name <name>]'],
];
// What each flag lets the other end do, said wherever a person picks one.
const ALLOWS = `What it can do from there:
  no flag           look, and nothing else
  --allow-actions   also pause, resume, stop and reorder jobs, and change settings such as your hours. No Face ID
  --allow-talk      all of that, and message your agents or answer their questions as you, with Face ID each time (phones only)
  --allow-talk --no-actions   message and answer with Face ID, and nothing else`;

export function menu() {
  console.log('Connect something to dibs on this Mac:\n');
  CHOICES.forEach(([, what, why, cmd], i) => console.log(`  ${i + 1}  ${what.padEnd(27)} ${why}\n     ${cmd}\n`));
  console.log(`${ALLOWS}\n`);
  console.log('A dibs account shows you each Mac. It doesn\'t join them together: for that, pick 5.\n');
  console.log('dibs connect --list shows everything connected, dibs connect --remove <id> disconnects one,');
  console.log('dibs connect --no-actions <id> stops one from changing jobs and settings, without pairing it again,');
  console.log('and dibs connect --approve <code> lets a new browser of your account in.');
}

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

export async function connect(args) {
  const [first, ...rest] = args;
  const web = () => import('./web.mjs');
  const relay = () => import('./relay.mjs');
  const flags = rest.filter(a => a.startsWith('--'));
  if (!first) {
    menu();
    if (!process.stdin.isTTY || !process.stdout.isTTY) return;
    const a = await ask('\nWhich one? (1-5, or Enter to stop) ');
    const pick = CHOICES[Number(a) - 1];
    if (!pick) return;
    console.log('');
    return connect([`--${pick[0]}`]);
  }
  if (first === '--browser') return (await web()).pair([]);
  if (first === '--phone') return (await web()).pair(['--remote', ...rest]);
  if (first === '--account') {
    // An account's browsers all share one device key, and a talking key belongs to one phone.
    if (rest.includes('--allow-talk')) die('an account can\'t talk: its browsers share one key, and talking needs a Face ID key on one phone. Pair that phone with dibs connect --phone --allow-talk');
    if (rest.some(a => a !== '--allow-actions')) die('dibs connect --account [--allow-actions]');
    return (await relay()).pairAccount({ act: rest.includes('--allow-actions') });
  }
  if (first === '--mcp') {
    const r = await relay();
    if (!r.load().mcp) await r.relay(['mcp', 'on']);
    console.log('');
    return (await web()).pair(flags);
  }
  if (first === '--machine') return (await web()).pair(['--machine', ...rest]);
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
  die(`unknown ${first}. dibs connect, or: ${CHOICES.map(c => `--${c[0]}`).join(', ')}, --list, --remove <id>, --no-actions <id>, --accounts, --approve <code>, --refuse <id>`);
}
