// Money as a shared resource (src/spend.mjs): one ledger of what agents spend and are about to,
// caps per day or month on all of it, a category or a project, and a check before spending that
// brings the person a one-way door past a cap. The page, the recap and the phone see it, and an
// on-demand VM records its own time.
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { HOME, tmp, sync, bg, until, nodeWrapper, posixFile } from './helpers.mjs';
import * as web from '../src/web.mjs';
import { gather, describe } from '../src/push.mjs';
import { ondemandOf, ondemand } from '../src/ondemand.mjs';

const test = nodeTest;
const ads = { agent: 'ads-agent' };
const person = { agent: 'viewer', env: { DIBS_OWNER: '1' } };
const ledger = (h, opts = person) => JSON.parse(sync(h, ['spend', '--json'], opts).out);
const events = h => { try { return fs.readFileSync(path.join(h, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
const questions = h => JSON.parse(sync(h, ['questions', '--json'], person).out).questions;
const ok = r => { assert.equal(r.code, 0, r.err); return r; };

test('spend is recorded by project and agent, and a hold counts against caps until payments draw it down or it is closed', t => {
  const h = tmp(t, 'spend');
  ok(sync(h, ['spend', 'cap', '210', '--on', 'apple-ads', '--per', 'month'], person));
  const s1 = ok(sync(h, ['spend', '150', '--on', 'apple-ads', '--project', 'poker', '-m', 'keyword bids'], ads));
  assert.equal(s1.out, 's1\n');
  ok(sync(h, ['spend', '$1,000.5', '--on', 'gcp', '--project', 'site', '-m', 'november bill'], { agent: 'infra' }));
  let j = ledger(h);
  assert.equal(j.month.total, 15000 + 100050, 'amounts are whole cents');
  assert.deepEqual(j.month.byProject, [{ name: 'site', amount: 100050 }, { name: 'poker', amount: 15000 }]);
  assert.deepEqual(j.month.byAgent, [{ name: 'infra', amount: 100050 }, { name: 'ads-agent', amount: 15000 }]);
  assert.deepEqual(j.caps.map(c => [c.name, c.used, c.limit]), [['apple-ads', 15000, 21000]], 'only apple-ads counts against its cap');

  // A budget about to be set: it counts in full at once, and the payments made against it draw it down.
  const hold = ok(sync(h, ['spend', 'hold', '50', '--on', 'apple-ads', '--project', 'poker', '-m', 'search match budget'], ads)).out.trim();
  assert.equal(ledger(h).caps[0].used, 20000);
  assert.equal(ok(sync(h, ['spend', 'check', '40', '--against', hold], ads)).out, 'ok\n', 'a payment the hold covers adds nothing');
  assert.match(sync(h, ['spend', 'check', '40', '--on', 'apple-ads', '--project', 'poker'], ads).err, /goes over apple-ads this month/, 'the same amount on top of it would pass the cap');
  const near = ok(sync(h, ['spend', '20', '--against', hold, '-m', 'search match, week 1'], ads));
  assert.match(near.err, /near the cap: apple-ads this month: \$200\.00 of \$210\.00 \(95%\)/);
  j = ledger(h);
  assert.equal(j.caps[0].used, 20000, 'a payment against a hold is part of it, not more on top');
  assert.equal(j.month.total, 15000 + 100050 + 2000, 'the payment is spent; the hold is not');
  assert.equal(j.month.held, 3000);
  assert.deepEqual(j.holds.map(e => [`s${e.id}`, e.left, e.project]), [[hold, 3000, 'poker']]);
  assert.equal(j.recent[0].project, 'poker', 'a payment against a hold takes its category and project');
  ok(sync(h, ['spend', 'close', hold], ads));
  assert.equal(ledger(h).caps[0].used, 17000, 'a closed hold stops counting what was left of it');
  assert.equal(sync(h, ['spend', 'close', hold], ads).code, 1);

  assert.equal(sync(h, ['spend', 'nine', '--on', 'x'], ads).code, 2);
  assert.equal(sync(h, ['spend', '5'], ads).code, 2, 'spent on what: --on is needed');
  assert.match(sync(h, ['spend'], person).out, /Spent this month: \$1,170\.50[\s\S]*poker {2}\$170\.00[\s\S]*infra {2}\$1,000\.50/);
});

test('a cap is set and lifted on the record, by whoever set it', t => {
  const h = tmp(t, 'spend');
  ok(sync(h, ['spend', 'cap', '40', '--per', 'day', '--project', 'poker'], { agent: 'lead', env: { AI_AGENT: '1' } }));
  assert.deepEqual(ledger(h).caps.map(c => [c.name, c.per, c.limit, c.by]), [['everything for poker', 'day', 4000, 'lead']]);
  ok(sync(h, ['spend', 'cap', '60', '--per', 'day', '--project', 'poker'], person));
  assert.equal(ledger(h).caps.length, 1, 'the same cap again replaces it');
  ok(sync(h, ['spend', 'cap', 'off', '--per', 'day', '--project', 'poker'], person));
  assert.equal(ledger(h).caps.length, 0);
  assert.equal(sync(h, ['spend', 'cap', '60', '--project', 'poker'], person).code, 2, 'per day or per month, said out loud');
  const log = events(h).filter(e => e.kind === 'override' && e.act === 'spend cap');
  assert.deepEqual(log.map(e => [e.by, e.byAgent, e.limit, e.from]), [['lead', true, 4000, null], ['the person', false, 6000, 4000], ['the person', false, null, 6000]]);
});

test('dibs spend check: within every cap it says ok at once; past one the person decides, and no is exit 78', async t => {
  const h = tmp(t, 'spend');
  const none = ok(sync(h, ['spend', 'check', '500', '--on', 'openai'], ads));
  assert.equal(none.out, 'ok\n');
  assert.match(none.err, /no cap covers openai/);
  ok(sync(h, ['spend', 'cap', '210', '--on', 'apple-ads', '--per', 'month'], person));
  ok(sync(h, ['spend', '180', '--on', 'apple-ads', '--project', 'poker', '-m', 'keyword bids'], ads));
  const within = ok(sync(h, ['spend', 'check', '30', '--on', 'apple-ads', '--project', 'poker'], ads));
  assert.equal(within.out, 'ok\n');
  assert.match(within.err, /within the cap: apple-ads this month: \$210\.00 of \$210\.00/);
  assert.equal(questions(h).length, 0, 'nobody was asked');

  assert.equal(sync(h, ['spend', 'check', '50', '--on', 'apple-ads', '--project', 'poker'], ads).code, 2, 'past a cap, -m says why for the person');
  const no = bg(t, h, ['spend', 'check', '50', '--on', 'apple-ads', '--project', 'poker', '-m', 'the holiday push is converting'], ads);
  await until(() => questions(h)[0]?.waiting);
  const [q] = questions(h);
  assert.equal(q.text, 'Spend $50.00 on apple-ads for poker? It goes over a spend cap.');
  assert.deepEqual([q.oneWay, q.options, q.recommend, q.who], [true, ['yes', 'no'], 'yes', 'ads-agent']);
  assert.match(q.cantUndo, /money spent on apple-ads can't be taken back/);
  assert.match(q.purpose, /the holiday push is converting \(over: apple-ads this month would be \$230\.00, cap \$210\.00/);
  // Another agent can't approve spending past a cap: its answer is turned away and the check keeps waiting.
  const peer = sync(h, ['answer', String(q.id), 'yes'], { agent: 'helper', env: { AI_AGENT: '1' } });
  assert.equal(peer.code, 78, peer.err);
  assert.match(peer.err, /only the person can answer question \d+ .*You're an agent \(helper\)/);
  assert.deepEqual([questions(h)[0].state, questions(h)[0].waiting, questions(h)[0].personOnly], ['open', true, true]);
  assert.equal(no.exitCode, null, 'the check is still waiting');
  ok(sync(h, ['answer', String(q.id), 'no'], person));
  assert.equal(await no.done, 78, no.err);
  assert.equal(no.out, 'no\n');
  assert.match(no.err, /not approved: don't spend it/);

  const yes = bg(t, h, ['spend', 'check', '40', '--on', 'apple-ads', '--project', 'poker', '-m', 'one more keyword'], ads);
  await until(() => questions(h).find(x => x.state === 'open')?.waiting);
  ok(sync(h, ['answer', String(questions(h).find(x => x.state === 'open').id), 'yes'], person));
  assert.equal(await yes.done, 0, yes.err);
  assert.equal(yes.out, 'yes\n');
  assert.deepEqual(events(h).filter(e => e.kind === 'spend' && e.act !== 'spent').map(e => [e.act, e.amount]), [['refused', 5000], ['approved', 4000]]);
  // A yes to one spend is no precedent: it isn't kept as a decision agents look up.
  assert.deepEqual(JSON.parse(ok(sync(h, ['decisions', '--json'], person)).out).decisions.map(d => d.text), []);

  // No answer in time: nothing was decided, exit 75, as for any question.
  const late = sync(h, ['spend', 'check', '99', '--on', 'apple-ads', '--project', 'poker', '-m', 'a bigger push', '--timeout', '1s'], ads);
  assert.equal(late.code, 75, late.err);
  assert.match(sync(h, ['help', 'all']).out, /78 refused, nothing ran: .*dibs spend check\s+\(over a cap and the person didn't say yes/);
});

test('the page, paired phones and the recap see spend by project and agent; the phone hears once a cap passes 80%', async () => {
  ok(sync(HOME, ['spend', 'cap', '100', '--on', 'cloud', '--per', 'month'], person));
  ok(sync(HOME, ['spend', '70', '--on', 'cloud', '--project', 'site', '-m', 'november bill'], { agent: 'infra' }));
  assert.equal(gather().filter(x => x.kind === 'spend').length, 0, '70% is no news');
  ok(sync(HOME, ['spend', '15', '--on', 'cloud', '--project', 'site', '-m', 'egress'], { agent: 'infra' }));
  const [n] = gather().filter(x => x.kind === 'spend');
  assert.equal(n.text, '$85.00 of the $100.00 cap this month (85%), spent or held.');
  assert.equal(describe([n]).title, 'Spend on cloud is near its cap');
  ok(sync(HOME, ['spend', '20', '--on', 'cloud', '--project', 'site', '-m', 'more egress'], { agent: 'infra' }));
  const [over] = gather().filter(x => x.kind === 'spend');
  assert.notEqual(over.key, n.key, 'passing the cap is news again');
  assert.equal(describe([over]).title, 'Spend on cloud passed its cap');

  const r = await web.api({ method: 'GET', path: '/api/spend' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.month.byProject.find(x => x.name === 'site'), { name: 'site', amount: 10500 });
  assert.deepEqual(r.json.month.byAgent.find(x => x.name === 'infra'), { name: 'infra', amount: 10500 });
  assert.equal(web.remoteAccess('GET', '/api/spend', false), null, 'a look-only phone may read it');
  const recap = JSON.parse(sync(HOME, ['recap', '--json', '--since', '1h'], person).out);
  assert.equal(recap.spent.byProject.find(x => x.name === 'site').amount, 10500);
  assert.ok(recap.spent.near.some(c => c.on === 'cloud'), 'the cap past 80% is in the recap');
  assert.match(sync(HOME, ['recap', '--since', '1h'], person).out, /Spent \$[\d,.]+: .*site \$105\.00/);
});

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-boat.mjs');
const ID = 'bx_spend123';
posixFile(nodeTest, 'the fake boat is a POSIX wrapper')('an on-demand VM records the time it was up as spend, at the price config gives', async t => {
  assert.throws(() => ondemandOf({ machines: { ondemand: [{ name: 'b', provider: 'boat', registry: 'r', match: 'dibs', perHour: 'cheap' }] } }), /perHour is what an hour of it costs/);
  const boatDir = tmp(t, 'boat');
  fs.writeFileSync(path.join(boatDir, 'state.json'), JSON.stringify({ vms: { [ID]: { state: 'running', pids: [] } } }));
  const registry = path.join(boatDir, 'VMS.md');
  fs.writeFileSync(registry, `| VM | Owner | Shared with | Use | Notes |\n|---|---|---|---|---|\n| ${ID} | me |  | dibs on-demand machine | Running |\n`);
  Object.assign(process.env, { DIBS_BOAT: nodeWrapper(boatDir, 'boat', FAKE), FAKE_BOAT_DIR: boatDir });
  t.after(() => { delete process.env.DIBS_BOAT; delete process.env.FAKE_BOAT_DIR; });
  const srv = { workers: new Map(), jobs: new Map(), trust: { only: () => null, invite: () => 'token' }, finish: () => {}, LOST: 76, fits: () => null, move: () => {} };
  // One price per size: the dedicated VM has 4 cores, boat's default size.
  const [c] = ondemandOf({ machines: { ondemand: [{ name: 'boat-1', provider: 'boat', registry, match: 'dibs', perHour: { small: 0.1, default: 0.5, large: 1 } }] } });
  const od = ondemand([c], srv, { port: 1, tick: 0, log: () => {} });
  const vm = od.vms.get('boat-1');
  Object.assign(vm, { state: 'running', id: ID, upSince: Date.now() - 2 * 36e5 });
  await od.stop(vm, 'its queue is empty');
  const boat = ledger(HOME).recent.filter(e => e.on === 'boat');
  assert.deepEqual(boat.map(e => [e.amount, e.who]), [[100, 'dibs']], 'two hours at $0.50');
  assert.match(boat[0].note, /^boat-1 up 120m, bx_spend123$/);
});
