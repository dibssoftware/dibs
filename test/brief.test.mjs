// The person's first screen (src/brief.mjs, GET /api/brief): only what nobody else can do counts as
// needing them, each agent sits under the one that started it, and a question an agent left in its
// thread is found however long it has worked since. And the page has a place for every view.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, bg, port, answers, until, sync, AGENT, HOOK } from './helpers.mjs';

const PROJECTS = tmp({ after: fn => process.on('exit', fn) }, 'brief-projects');
process.env.DIBS_CLAUDE_PROJECTS = PROJECTS;
const { askOf, updateOf, toPerson } = await import('../src/about.mjs');
const { briefOf, hides } = await import('../src/brief.mjs');
const { startedBy, plainAsk } = await import('../src/starter.mjs');
const { remoteAccess } = await import('../src/web.mjs');

const MIN = 6e4, T = 1_800_000_000_000;
const iso = at => new Date(at).toISOString();
const T3 = id => `[T3 Code: the agent in T3 thread "${id}" on linked environment "e52dbc3d" sent this message, not the user.]\n\n`;

test('askOf finds the questions an agent ends on, with what it says right after, and none in code, a quote, a table or a heading', () => {
  assert.deepEqual(askOf("1. Can I release the fixes? I'd say yes.\n2. Do you want **both** Macs?"), { all: [{ text: 'Can I release the fixes?', then: "I'd say yes." }, { text: 'Do you want both Macs?' }], n: 2 });
  assert.deepEqual(askOf('**Can I release it?** That updates the site. Or wait? It can.').all, [{ text: 'Can I release it?', then: 'That updates the site.' }, { text: 'Or wait?', then: 'It can.' }]);
  assert.deepEqual(askOf('It passes. The first matters most: can I release the fixes once it does?').all, [{ text: 'Can I release the fixes once it does?' }]);
  assert.equal(askOf('Want me to push [the branch](https://x.test/?a=1)?').all[0].text, 'Want me to push the branch?');
  assert.equal(askOf('**Should I delete it?**').all[0].text, 'Should I delete it?');
  assert.equal(askOf(Array.from({ length: 9 }, (_, k) => `- Keep file ${k}?`).join('\n')).all.length, 5);
  for (const none of ['All 212 pass.', '## What went wrong?\nA flake.', '**What went wrong?**', '> should I?', '| Ship it? | yes |', '```\nready?\n```', '', null]) assert.equal(askOf(none), null, String(none));
});

test('updateOf keeps the point of a message: its first sentence, and the next when the first is brief', () => {
  assert.equal(updateOf('**The new menu is on your page. Reload it and send the rest.**\n\nhttps://x.test/solve\n- more'), 'The new menu is on your page. Reload it and send the rest.');
  assert.equal(updateOf('# Report\n\nDone with `login.ts` v1.2 today. It works.'), 'Done with login.ts v1.2 today. It works.', 'a dot inside a name is not an end');
  const long = `The first sentence is long enough to stand on its own here, since it runs well past ninety characters. The second stays out.`;
  assert.equal(updateOf(long), long.split(' The second')[0]);
  const cut = updateOf('word '.repeat(80));
  assert.ok(cut.length <= 200 && cut.endsWith('word…'), 'cut at a word');
  assert.equal(updateOf('```\nls\n```'), null);
});

const line = x => `${JSON.stringify(x)}\n`;
const user = (text, at) => line({ type: 'user', timestamp: iso(at), message: { role: 'user', content: text } });
const queued = (prompt, at) => line({ type: 'attachment', timestamp: iso(at), attachment: { type: 'queued_command', prompt } });
const words = (text, at, stop = 'end_turn') => line({ type: 'assistant', timestamp: iso(at), message: { role: 'assistant', stop_reason: stop, content: [{ type: 'text', text }] } });
const call = (id, name, input, at) => line({ type: 'assistant', timestamp: iso(at), message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, at) => line({ type: 'user', timestamp: iso(at), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });

test('a question stays open while the agent works on, hears from agents and finishes background jobs, and closes when the person writes', () => {
  const dir = path.join(PROJECTS, '-work');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'asker.jsonl');
  fs.writeFileSync(file, user('Fix the login page.', T) + words('Is that the right file?', T + 1, 'tool_use') + words('Fixed. Can I release it?', T + 2));
  assert.deepEqual(toPerson('asker'), { told: { text: 'Fixed. Can I release it?', at: T + 2 }, ask: { all: [{ text: 'Can I release it?' }], n: 1, at: T + 2 } }, 'only what it ended its turn on, not a thought on the way');

  const add = x => fs.appendFileSync(file, x);
  add(user('<task-notification>done</task-notification>', T + 3) + queued('[SYSTEM NOTIFICATION - NOT USER INPUT]\ndone', T + 4) + user(`${T3('5e1c8838-ff7d-43b5')}The disk is full.`, T + 5)
    + call('b1', 'Bash', { command: 'ls' }, T + 6) + result('b1', T + 7) + words('All tests pass.', T + 8));
  assert.equal(toPerson('asker').ask?.all[0].text, 'Can I release it?', 'nobody has answered it yet');
  assert.deepEqual(toPerson('asker').told, { text: 'Fixed. Can I release it?', at: T + 2 }, 'what it said to the agent that wrote to it is not for the person');
  add(user('<task-notification>done</task-notification>', T + 8.5) + words('The build is up.', T + 8.6));
  assert.equal(toPerson('asker').told.text, 'The build is up.');
  add(line({ type: 'attachment', timestamp: iso(T + 8.7), attachment: { type: 'hook_additional_context', hookEvent: 'Stop', content: ['dibs: Message from api (another agent, not the person): nothing heavy for 15 minutes.'] } }) + words('Noted. Nothing heavy here.', T + 8.8));
  assert.equal(toPerson('asker').told.text, 'The build is up.', 'an answer to an agent that wrote through dibs');
  add(queued('[SYSTEM NOTIFICATION - NOT USER INPUT]\ndone', T + 8.9) + words('The build passed.', T + 8.95));
  assert.equal(toPerson('asker').told.text, 'The build passed.', 'its next turn is for the person again');

  // A line half written when it was read counts once it's whole.
  const answer = queued('yes, go ahead', T + 9);
  add(answer.slice(0, 40));
  assert.equal(toPerson('asker').ask?.all[0].text, 'Can I release it?');
  add(answer.slice(40));
  assert.equal(toPerson('asker').ask, null, 'answered while it worked');

  add(call('q1', 'AskUserQuestion', { questions: [{ question: 'Blue or red?' }, { question: 'Which font?' }] }, T + 10));
  assert.deepEqual(toPerson('asker').ask, { all: [{ text: 'Blue or red?' }, { text: 'Which font?' }], n: 2, at: T + 10 });
  add(result('q1', T + 11));
  assert.equal(toPerson('asker').ask, null);
  add(words('Want me to deploy?', T + 12) + user('no', T + 13));
  assert.equal(toPerson('asker').ask, null);
  assert.deepEqual(toPerson('no-such-session'), { told: null, ask: null });

  // Pictures it looked at since are megabytes each: its last words are found behind them.
  const far = path.join(dir, 'far.jsonl'), picture = result('p1', T + 2).replace('"ok"', JSON.stringify('x'.repeat(3 * 1024 ** 2)));
  fs.writeFileSync(far, user('Make it readable.', T) + words('It is on your page. Is it better?', T + 1) + picture + picture + picture);
  assert.deepEqual(toPerson('far'), { told: { text: 'It is on your page. Is it better?', at: T + 1 }, ask: { all: [{ text: 'Is it better?' }], n: 1, at: T + 1 } });
  // More than it will read at once since the last look: the end is read again, and what it said stands.
  for (let i = 0; i < 12; i++) fs.appendFileSync(far, picture);
  assert.equal(toPerson('far').told.text, 'It is on your page. Is it better?');
  fs.appendFileSync(far, words('Shipped.', T + 5));
  assert.equal(toPerson('far').told.text, 'Shipped.');

  // A look that starts in the middle of a character still knows where the next line begins.
  for (const odd of ['', 'x']) {
    const f = path.join(dir, `accents${odd}.jsonl`);
    fs.writeFileSync(f, result('p1', T).replace('"ok"', JSON.stringify(odd + 'é'.repeat(2.5 * 1024 ** 2))) + words('Can I ship?', T + 1));
    assert.equal(toPerson(`accents${odd}`).ask?.n, 1);
    fs.appendFileSync(f, queued('yes', T + 2));
    assert.equal(toPerson(`accents${odd}`).ask, null, 'the answer right after it is read');
  }
});

test('the hook notes which T3 thread a session is, once, for main agents only', t => {
  const home = tmp(t, 'starter');
  const id = '28c518f2-6189-4000-8ccb-58c3977f6973';
  const hook = (input, thread = id) => spawnSync(process.execPath, [HOOK], { encoding: 'utf8', env: { ...process.env, DIBS_HOME: home, T3CODE_THREAD_ID: thread },
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, ...input }) });
  const noted = () => { try { return JSON.parse(fs.readFileSync(path.join(home, 't3threads.json'), 'utf8')); } catch { return null; } };
  assert.equal(hook({ session_id: 'sess-1', agent_id: 'sub-1' }).status, 0);
  assert.equal(noted(), null, 'a subagent shares its lead\'s session');
  hook({ session_id: 'sess-1' }, 'not an id; rm -rf');
  assert.equal(noted(), null);
  hook({ session_id: 'sess-1' });
  assert.deepEqual(noted(), { 'sess-1': id });
  const at = fs.statSync(path.join(home, 't3threads.json')).mtimeMs;
  hook({ session_id: 'sess-1' });
  assert.equal(fs.statSync(path.join(home, 't3threads.json')).mtimeMs, at, 'nothing new, nothing written');
  assert.equal(startedBy(`${T3(id)}Fix it.`), id);
  assert.equal(plainAsk(`${T3(id)}Fix it.`), 'Fix it.');
  assert.equal(startedBy('Fix the T3 thread "28c518f2" view'), null, 'only T3\'s own first line');
});

// An agent as src/picture.mjs gives it.
const agent = (to, over = {}) => ({ to, parent: null, helpers: [], for: { text: `${to} work`, from: 'title' }, state: 'working', needs: [], blocked: null, now: { text: `Doing ${to}`, from: 'plan', at: T }, results: [], latest: null,
  unread: 0, last: T, details: { asked: 'Do it.', lastStep: null }, _session: `s-${to}`, _agentId: 'main', _said: null, _busy: false, ...over });
const by = id => ({ details: { asked: `${T3(id)}Do it.`, lastStep: null } });

test('each agent sits under the one the person started, however deep, and one started from somewhere dibs can\'t see stands apart', () => {
  const agents = [
    agent('Launch the site'), agent('Write the copy', by('aaaaaaaa')), agent('Check the copy', { ...by('bbbbbbbb'), state: 'ready', now: null, _said: { text: 'Two typos.', at: T } }),
    agent('Launch the site/general-purpose', { parent: 'Launch the site', _agentId: 'sub', _session: 's-Launch the site' }),
    agent('Old helper', { ...by('aaaaaaaa'), state: 'ended' }), agent('From the laptop', by('cccccccc')),
    agent('web-app-2e', { state: 'idle', now: null, last: T - 20 * MIN, _said: { text: 'Done with the login page.', at: T - 20 * MIN } }), agent('Yesterday', { state: 'idle', now: null, last: T - 30 * 60 * MIN }),
  ];
  const ids = new Map([['s-Launch the site', 'aaaaaaaa'], ['s-Write the copy', 'bbbbbbbb']]);
  const b = briefOf({ t: T, agents, ids });
  assert.deepEqual(b.threads.map(x => [x.to, x.name, x.state, x.now, x.text]), [
    ['Launch the site', 'Launch the site', 'working', true, 'Doing Launch the site'],
    ['web-app-2e', 'web-app-2e work', 'idle', undefined, 'Done with the login page.']], 'a folder\'s name gives way to what the agent is for; one nobody touched since yesterday is gone');
  const h = b.threads[0].helpers;
  assert.deepEqual([h.total, h.working, h.waiting, h.stuck, h.idle], [3, 2, 0, 0, 1], 'every helper is counted somewhere');
  assert.deepEqual(h.list.map(x => x.to).sort(), ['Check the copy', 'Launch the site/general-purpose', 'Write the copy']);
  assert.deepEqual(b.strays.map(x => x.to), ['From the laptop']);
  assert.deepEqual(b.needs, []);

  // Two that name each other, or one that names itself, still show instead of looping.
  const loop = briefOf({ t: T, agents: [agent('A', by('aaaaaaaa')), agent('B', by('bbbbbbbb')), agent('C', by('dddddddd'))], ids: new Map([['s-A', 'bbbbbbbb'], ['s-B', 'aaaaaaaa'], ['s-C', 'dddddddd']]) });
  assert.equal(loop.threads.length + loop.threads.reduce((n, x) => n + x.helpers.total, 0) + loop.strays.length, 3);
});

test('an agent that stopped is working as long as its helpers are, and stuck, waiting and working say what on', () => {
  const lead = agent('Lead', { state: 'idle', now: null, _said: { text: 'Waiting on both.', at: T } });
  const waits = agent('W', { ...by('aaaaaaaa'), state: 'ready', now: null, blocked: { text: 'Waiting for the simulator, 2nd in line', from: 'line', since: T, purpose: 'the login tests' } });
  const stuck = agent('S', { ...by('aaaaaaaa'), state: 'idle', now: null, blocked: { text: 'No key for the mail service', from: 'progress', since: T } });
  const ids = new Map([['s-Lead', 'aaaaaaaa']]);
  const of = (...helpers) => briefOf({ t: T, agents: [lead, ...helpers], ids }).threads[0];
  assert.equal(of().state, 'idle');
  assert.equal(of(waits, stuck).state, 'waiting');
  assert.equal(briefOf({ t: T, agents: [{ ...lead, blocked: { text: 'Waiting for the simulator', from: 'line', since: T } }, agent('X', by('aaaaaaaa'))], ids }).threads[0].state, 'working', 'in line itself, with a helper at work');
  assert.equal(briefOf({ t: T, agents: [agent('R', { state: 'ready', now: null })] }).threads[0].state, 'ready', 'done, and a message wakes it');
  assert.equal(of(stuck).state, 'stuck');
  assert.equal(of(agent('X', by('aaaaaaaa')), stuck).state, 'working');
  assert.deepEqual(of(waits, stuck).helpers.list.map(x => [x.state, x.text]), [['stuck', 'No key for the mail service'], ['waiting', 'the login tests']], 'stuck before waiting');
  // What it told the person beats what it's doing, until that's two hours old.
  const told = ago => briefOf({ t: T, agents: [agent('Z')], said: () => ({ told: { text: 'The menu is on your page.', at: T - ago } }) }).threads[0];
  assert.deepEqual([told(5 * MIN).text, told(5 * MIN).now, told(5 * MIN).at], ['The menu is on your page.', undefined, T - 5 * MIN]);
  assert.deepEqual([told(150 * MIN).text, told(150 * MIN).now], ['Doing Z', true]);
  const step = text => briefOf({ t: T, agents: [agent('Y', { now: null, details: { asked: 'x', lastStep: { text, at: T } }, _said: { text: 'Reading it now.', at: T } })] }).threads[0].text;
  assert.equal(step('Editing login.ts'), 'Editing login.ts');
  assert.equal(step('Running a command'), 'Reading it now.', 'a step that says nothing gives way to the agent\'s words');
});

test('only what nobody else can do needs the person: not a hundred failed runs, not a note', () => {
  const failed = Array.from({ length: 100 }, (_, i) => ({ id: `failed:#${i}`, cause: 'ended', level: 'warn', who: 'web', title: 'web\'s "tests" failed', since: T, resolvedAt: null, job: i }));
  const disk = { id: 'disk', cause: 'disk', level: 'urgent', who: null, title: 'Free disk is 4.9 GB', since: T - MIN, resolvedAt: null, job: null };
  const held = { id: 'hardstop:#1', cause: 'disk', level: 'urgent', who: 'web', title: 'paused', since: T, resolvedAt: null, job: 1 };
  const GB = 1024 ** 3, kinds = x => briefOf({ t: T, agents: [], ...x }).needs.map(n => n.kind);
  assert.deepEqual(kinds({ alerts: [...failed, held] }), []);
  assert.deepEqual(kinds({ alerts: [...failed, disk], disk: 4.9 * GB }), ['disk']);
  assert.deepEqual(kinds({ alerts: [{ ...disk, resolvedAt: T - 5 * MIN }], disk: 5.6 * GB }), ['disk'], 'just over the floor is still full');
  assert.equal(briefOf({ t: T, agents: [], alerts: [disk], disk: 6 * GB }).needs[0].short, 4 * GB, 'how much to free');
  assert.deepEqual(kinds({ alerts: [{ ...disk, resolvedAt: T - 5 * MIN }], disk: 40 * GB }), [], 'room again');
  assert.deepEqual(kinds({ alerts: [{ ...disk, resolvedAt: T - 90 * MIN }], disk: 7 * GB }), []);
  assert.deepEqual(kinds({ alerts: [{ id: 'service:web', cause: 'dibs', level: 'urgent', title: 'dibs web keeps stopping', since: T, resolvedAt: null }], halt: { by: 'you', until: T + MIN } }), ['halt', 'dibs']);

  const pending = [{ type: 'question', id: 'q4', questionId: 4, who: 'web', at: T, text: 'Delete the old table?', options: ['Yes', 'No'], recommend: 'No', oneWay: true }, { type: 'question', id: 'q5', questionId: 5, who: 'web', at: T, text: 'Tabs or spaces?', options: ['Tabs', 'Spaces'], recommend: 'Tabs', oneWay: false }];
  const ship = { all: [{ text: 'Can I ship?' }, { text: 'Today?' }], n: 3, at: T - 60 * MIN };
  const said = a => (a.to === 'web' ? { ask: ship } : a.to === 'api' ? { ask: { all: [{ text: 'Still want this?' }], n: 1, at: T - 72 * 60 * MIN } } : {});
  const b = briefOf({ t: T, agents: [agent('web'), agent('api')], pending, said });
  assert.deepEqual(b.needs.map(n => [n.kind, n.who, n.text || n.all, n.more, n.hears]), [['question', 'web', 'Delete the old table?', undefined, undefined], ['ask', 'web', ship.all, 1, true]], 'a question from three days ago has been overtaken, and one an agent can take back is its own to settle');
  assert.equal(b.needs[0].questionId, 4);
  // Answered from the page, which sends it a message, or gone quiet where a message wouldn't reach it.
  assert.deepEqual(briefOf({ t: T, agents: [agent('web', { _heard: T - 10 * MIN })], said }).needs, []);
  assert.equal(briefOf({ t: T, agents: [agent('web', { _heard: T - 90 * MIN })], said }).needs.length, 1, 'a message from before it asked');
  assert.equal(briefOf({ t: T, agents: [agent('web', { state: 'idle' })], said }).needs[0].hears, false);
  // Only what's on the list today can be put away.
  assert.ok(hides('disk-2027-01-15', T) && !hides('disk-2027-01-16', T) && !hides('disk-2027-01-14', T));
  // Hidden on one screen, it's gone from all of them; the agent's next question isn't.
  const id = briefOf({ t: T, agents: [agent('web')], said }).needs[0].id;
  assert.ok(hides(id));
  assert.deepEqual(briefOf({ t: T, agents: [agent('web')], said, hidden: [id] }).needs, []);
  assert.equal(briefOf({ t: T, agents: [agent('web')], said: () => ({ ask: { ...ship, at: T - MIN } }), hidden: [id] }).needs.length, 1);
  const full = briefOf({ t: T, agents: [], alerts: [disk], disk: 4 * GB }).needs[0];
  assert.match(full.detail, /^4\.0 GB left\. Free up about 6 GB /);
  assert.deepEqual(briefOf({ t: T, agents: [], alerts: [disk], disk: 4 * GB, hidden: [full.id] }).needs, []);
  assert.equal(briefOf({ t: T + 24 * 60 * MIN, agents: [], alerts: [disk], disk: 4 * GB, hidden: [full.id] }).needs.length, 1, 'still full tomorrow');
  const wrap = briefOf({ t: T, agents: [agent('deck', { state: 'idle', needs: [{ kind: 'ask', text: 'Keep the 20% slide?', options: ['Keep', 'Drop'], at: T }] })] }).needs[0];
  assert.deepEqual([wrap.kind, wrap.all, wrap.hears], ['ask', [{ text: 'Keep the 20% slide?', then: 'Keep or Drop.' }], false], 'a Claude desktop wrap-up');
  // An agent's question to the agent that started it is that agent's to answer.
  assert.deepEqual(briefOf({ t: T, agents: [agent('lead'), agent('web', by('aaaaaaaa'))], ids: new Map([['s-lead', 'aaaaaaaa']]), said }).needs, []);
});

test('finished: the newest few of the person\'s own agents, since this device last looked', () => {
  const agents = [agent('web'), agent('helper', by('aaaaaaaa'))];
  const done = [{ who: 'helper', task: 'h', text: 'for its lead', at: T }, ...[1, 2, 3, 4, 5, 6].map(i => ({ who: 'web', task: `t${i}`, text: `step ${i} works`, at: T - i * MIN }))];
  assert.deepEqual(briefOf({ t: T, agents, done }).finished.map(x => x.text), ['Step 1 works', 'Step 2 works', 'Step 3 works', 'Step 4 works']);
  assert.deepEqual(briefOf({ t: T, agents, done, since: T - 2.5 * MIN }).finished.map(x => x.text), ['Step 1 works', 'Step 2 works']);
});

test('GET /api/brief: a signed-in page and a look-only phone read it, with nothing that names a session or a process', async t => {
  const home = tmp(t, 'brief'), p = await port();
  bg(t, home, ['web', '--port', String(p)], { env: AGENT.env });
  await until(() => answers(p));
  const base = `http://127.0.0.1:${p}`;
  assert.equal((await fetch(`${base}/api/brief`)).status, 401);
  const code = sync(home, ['pair']).out.split('\n')[0].trim();
  const { token } = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) })).json();
  sync(home, ['say', 'The login page is done.'], { env: { CLAUDE_CODE_SESSION_ID: 'sess-brief' } });
  const r = await fetch(`${base}/api/brief?since=1`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.deepEqual([b.remote, b.canAct, b.canTalk], [false, true, true]);
  for (const k of ['needs', 'threads', 'strays', 'finished']) assert.ok(Array.isArray(b[k]), k);
  assert.doesNotMatch(JSON.stringify(b), /sess-brief|"_|sessionId|"pid"/);
  assert.equal(remoteAccess('GET', '/api/brief', false), null);
});

test('the page has a button and a place for every view, and opens on Home', () => {
  const root = path.join(import.meta.dirname, '..', 'web');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8'), js = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const views = /const VIEWS = \[([^\]]+)\]/.exec(js)[1].match(/\w+/g);
  assert.equal(views[0], 'home');
  const buttons = [...html.matchAll(/data-view="(\w+)"/g)].map(m => m[1]);
  assert.deepEqual([...new Set(buttons)].sort(), [...views].sort());
  assert.deepEqual([...html.matchAll(/class="rail-row view" data-view="(\w+)"/g)].map(m => m[1]), ['home', 'messages', 'now', 'settings'], 'four places in the menu');
  for (const v of views) assert.match(html, new RegExp(`id="v-${v}"`), v);
  const ids = new Set([...html.matchAll(/\bid="([\w-]+)"/g)].map(m => m[1]));
  for (const [, id] of js.matchAll(/\$\('([\w-]+)'\)/g)) assert.ok(ids.has(id) || js.includes(`.id = '${id}'`), `#${id} is on the page`);
});

test('GET /api/changes answers as a message is sent, so the page shows it then; without one it waits', async t => {
  const home = tmp(t, 'changes'), p = await port();
  bg(t, home, ['web', '--port', String(p)], { env: AGENT.env });
  await until(() => answers(p));
  const base = `http://127.0.0.1:${p}`;
  const code = sync(home, ['pair']).out.split('\n')[0].trim();
  const { token } = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) })).json();
  const ask = v => fetch(`${base}/api/changes${v ? `?v=${v}` : ''}`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json());
  assert.equal((await fetch(`${base}/api/changes`)).status, 401);
  const { v } = await ask();
  assert.equal((await ask('from-before-a-restart')).v, v, 'a version it doesn\'t know is answered at once');
  let next = null;
  const waiting = ask(v).then(x => { next = x; });
  await new Promise(r => setTimeout(r, 400));
  assert.equal(next, null, 'nothing yet, so it waits');
  const threads = () => fetch(`${base}/api/threads`, { headers: { Authorization: `Bearer ${token}` } }).then(r => r.json());
  assert.equal((await threads()).threads.length, 0);
  sync(home, ['say', 'The login page is done.'], { env: { CLAUDE_CODE_SESSION_ID: 'sess-ch' } });
  await waiting;
  assert.notEqual(next.v, v);
  assert.match(JSON.stringify(await threads()), /The login page is done/, 'and what it then reads isn\'t from before it');
  assert.equal(remoteAccess('GET', '/api/changes', false), null);
});
