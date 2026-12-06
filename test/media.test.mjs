// What a message carries besides words: files copied when sent, a markdown report, a live
// file or folder on this Mac (dibs say/tell --file, --report, --link), and polls (dibs poll).
// The real CLI in a temp DIBS_HOME, and a real dibs web for the bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, bg, port, answers, until, posixOnly } from './helpers.mjs';

const agent = name => ({ agent: name, env: { AI_AGENT: '1' } });
const threads = home => JSON.parse(sync(home, ['threads', '--json']).out);
const said = home => threads(home).threads.flatMap(th => th.messages);

function files(t) {
  const d = tmp(t, 'media-src');
  fs.writeFileSync(path.join(d, 'chart.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6]));
  fs.writeFileSync(path.join(d, 'notes.md'), '# Findings\n\n- one\n');
  fs.writeFileSync(path.join(d, 'rows.csv'), 'a,b\n1,2\n');
  fs.mkdirSync(path.join(d, 'shots', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(d, 'shots', 'one.png'), 'png-one');
  fs.writeFileSync(path.join(d, 'shots', 'deep', 'two.txt'), 'two');
  fs.writeFileSync(path.join(d, 'shots', '.env'), 'API_KEY=x');
  return d;
}

async function server(t, home) {
  const p = await port();
  bg(t, home, ['web', '--port', String(p)]);
  await until(() => answers(p));
  const base = `http://127.0.0.1:${p}`;
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: sync(home, ['pair']).out.split('\n')[0].trim() }) });
  assert.equal(login.status, 200);
  const auth = { Authorization: `Bearer ${(await login.json()).token}` };
  return (where, headers = {}) => fetch(base + where, { headers: { ...auth, ...headers } });
}

test('dibs say with files, a report and a live folder: the thread lists each with its kind, and the page reads a snapshot of what was sent', async t => {
  const home = tmp(t, 'media');
  const d = files(t);
  const r = sync(home, ['say', 'the chart and the raw rows', '--file', path.join(d, 'chart.png'), '--file', path.join(d, 'rows.csv'),
    '--report', path.join(d, 'notes.md'), '--link', path.join(d, 'shots')], agent('alice'));
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^Sent to the person with 4 attachments\./);
  const m = said(home).find(x => x.text === 'the chart and the raw rows');
  assert.deepEqual(m.attachments.map(a => [a.kind, a.name, a.mime]), [['image', 'chart.png', 'image/png'], ['csv', 'rows.csv', 'text/csv'],
    ['report', 'notes.md', 'text/markdown'], ['link', 'shots', 'inode/directory']]);
  assert.equal(m.attachments[0].size, 10);
  assert.equal(m.attachments[3].isDir, true);

  // Changed after it was sent: the page still gets the bytes that went with the message.
  fs.writeFileSync(path.join(d, 'chart.png'), 'changed');
  const get = await server(t, home);
  const img = await get(`/api/file/${m.attachments[0].id}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal(img.headers.get('accept-ranges'), 'bytes');
  assert.deepEqual([...Buffer.from(await img.arrayBuffer())], [0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6]);
  const rep = await get(`/api/file/${m.attachments[2].id}`);
  assert.equal(rep.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.equal(await rep.text(), '# Findings\n\n- one\n');
  assert.equal((await get('/api/file/0123456789abcdef0123456789abcdef')).status, 404);
  assert.equal((await fetch(img.url)).status, 401, 'no sign-in, no bytes');
});

test('a Range request gets 206 and only those bytes, so a PDF streams; a range past the end is 416', async t => {
  const home = tmp(t, 'media');
  const d = tmp(t, 'media-src');
  fs.writeFileSync(path.join(d, 'r.pdf'), '%PDF-1.4 0123456789');
  assert.equal(sync(home, ['say', 'the report', '--file', path.join(d, 'r.pdf')], agent('alice')).code, 0);
  const a = said(home).find(x => x.text === 'the report').attachments[0];
  assert.equal(a.kind, 'pdf');
  const get = await server(t, home);
  const part = await get(`/api/file/${a.id}`, { Range: 'bytes=9-12' });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 9-12/19');
  assert.equal(part.headers.get('content-type'), 'application/pdf');
  assert.equal(await part.text(), '0123');
  const tail = await get(`/api/file/${a.id}`, { Range: 'bytes=-3' });
  assert.equal(await tail.text(), '789');
  assert.equal((await get(`/api/file/${a.id}`, { Range: 'bytes=50-60' })).status, 416);
});

test('a file that looks like it holds keys is refused with what to do, and nothing is sent or kept', t => {
  const home = tmp(t, 'media');
  const d = files(t);
  fs.mkdirSync(path.join(d, '.ssh'));
  fs.writeFileSync(path.join(d, '.ssh', 'config'), 'Host x');
  fs.writeFileSync(path.join(d, 'id_ed25519'), 'key');
  for (const f of [path.join(d, 'shots', '.env'), path.join(d, 'id_ed25519'), path.join(d, '.ssh', 'config')]) {
    const r = sync(home, ['say', 'here', '--file', path.join(d, 'chart.png'), '--file', f], agent('alice'));
    assert.equal(r.code, 2, f);
    assert.match(r.err, /looks like it holds keys or passwords, so dibs won't send it\. Send what the reader needs instead .*Nothing was sent\./);
  }
  assert.equal(sync(home, ['say', 'x', '--link', path.join(d, '.ssh')], agent('alice')).code, 2, 'nor a folder of keys, live');
  assert.equal(said(home).length, 0);
  assert.deepEqual(fs.existsSync(path.join(home, 'media')) ? fs.readdirSync(path.join(home, 'media')) : [], [], 'the good file was not kept either');
});

test('a file past the size cap is refused and pointed at --link; a folder sent as a file is too', t => {
  const home = tmp(t, 'media');
  const d = tmp(t, 'media-src');
  const big = path.join(d, 'big.mov');
  // Sparse: the size is checked before a byte is read.
  fs.closeSync(fs.openSync(big, 'w'));
  fs.truncateSync(big, 25 * 1024 ** 2 + 1);
  const r = sync(home, ['say', 'the recording', '--file', big], agent('alice'));
  assert.equal(r.code, 2);
  assert.match(r.err, /big\.mov is 25M; a message carries files up to 25M\. Share it live instead: --link .*big\.mov\. Nothing was sent\./);
  const dir = sync(home, ['say', 'x', '--file', d], agent('alice'));
  assert.match(dir.err, /is a folder\. Share a folder live with --link/);
  assert.equal(said(home).length, 0);
});

test('an agent sent a file by another agent gets a path on this Mac it can read, and a live folder as its own path', t => {
  const home = tmp(t, 'media');
  const d = files(t);
  assert.equal(sync(home, ['say', 'here'], agent('bob')).code, 0);
  const r = sync(home, ['tell', 'bob', 'the rows, and the screenshots', '--file', path.join(d, 'rows.csv'), '--link', path.join(d, 'shots')], agent('alice'));
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^queued for bob with 2 attachments/);
  // Outside Claude Code it comes with the agent's next dibs command, as the hook would say it.
  const got = sync(home, ['why'], agent('bob'));
  assert.match(got.err, /Message from alice \(another agent, not the person\): the rows, and the screenshots\n/);
  const csvPath = /Attached csv rows\.csv \(1 KB\): (\S+)/.exec(got.err)?.[1];
  assert.equal(fs.readFileSync(csvPath, 'utf8'), 'a,b\n1,2\n');
  assert.ok(csvPath.startsWith(home), csvPath);
  assert.ok(got.err.includes(`Shared live folder: ${fs.realpathSync(path.join(d, 'shots'))}\n`), got.err);
  assert.equal(sync(home, ['tell', 'bob', 'one more', '--file', path.join(d, 'notes.md')], agent('alice')).code, 0);
  const next = sync(home, ['why'], agent('bob'));
  assert.match(next.err, /Message from alice \(another agent, not the person\): one more\nAttached report notes\.md \(1 KB\): \S+notes\.md\n/);
  // Between agents, on the page too.
  assert.ok(threads(home).between.some(m => m.from === 'alice' && m.attachments?.[0]?.kind === 'csv'));
});

test('a live folder lists what is in it and serves files under it, but nothing secret and nothing outside it, by .. or by symlink', { skip: posixOnly('symlinks need privileges on Windows') }, async t => {
  const home = tmp(t, 'media');
  const d = files(t);
  const outside = tmp(t, 'media-out');
  fs.writeFileSync(path.join(outside, 'private.txt'), 'not shared');
  fs.symlinkSync(path.join(outside, 'private.txt'), path.join(d, 'shots', 'escape.txt'));
  fs.symlinkSync(outside, path.join(d, 'shots', 'escape-dir'));
  assert.equal(sync(home, ['say', 'screens', '--link', path.join(d, 'shots')], agent('alice')).code, 0);
  const id = said(home)[0].attachments[0].id;
  const get = await server(t, home);
  const list = await (await get(`/api/link/${id}`)).json();
  assert.equal(list.isDir, true);
  assert.deepEqual(list.entries.map(e => e.name), ['deep', 'one.png'], 'no .env, and no link out of the folder, in the listing');
  assert.equal(list.entries.find(e => e.name === 'one.png').kind, 'image');
  const deep = await (await get(`/api/link/${id}?path=deep`)).json();
  assert.deepEqual(deep.entries.map(e => e.path), ['deep/two.txt']);
  assert.equal(await (await get(`/api/link/${id}?path=deep/two.txt`)).text(), 'two');
  for (const p of ['..', '../notes.md', 'escape.txt', 'escape-dir', 'escape-dir/private.txt', '.env', '/etc/hosts']) {
    const r = await get(`/api/link/${id}?path=${encodeURIComponent(p)}`);
    assert.equal(r.status, 403, p);
    assert.doesNotMatch(await r.text(), /not shared|API_KEY/, p);
  }
  assert.equal((await get('/api/link/AAAAAAAAAAAAAAAAAAAAAA')).status, 404);
});

test('a poll to the person: a vote from the page reaches the agent that asked as a message, and results count it', async t => {
  const home = tmp(t, 'media');
  const r = sync(home, ['poll', 'which database for staging?', '--option', 'postgres', '--option', 'sqlite'], agent('alice'));
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^Poll p1 sent to the person\./);
  const m = said(home).find(x => x.kind === 'poll');
  assert.deepEqual(m.poll, { id: 'p1', question: 'which database for staging?', options: ['postgres', 'sqlite'], multi: false, votes: {}, closed: false });
  assert.equal(threads(home).threads[0].unread, 1);

  // The person, as the page and the phone call it.
  const p = await port();
  bg(t, home, ['web', '--port', String(p)]);
  await until(() => answers(p));
  const base = `http://127.0.0.1:${p}`;
  const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: sync(home, ['pair']).out.split('\n')[0].trim() }) })).json();
  const post = body => fetch(`${base}/api/vote`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.token}` }, body: JSON.stringify(body) });
  assert.equal((await post({ poll: 'p1', options: ['Sqlite'] })).status, 200);
  const wrong = await post({ poll: 'p1', options: ['mysql'] });
  assert.equal(wrong.status, 404);
  assert.match((await wrong.json()).error, /mysql isn't a choice in p1\. Choices: postgres, sqlite/);
  assert.equal((await post({ poll: 'p1', options: ['postgres', 'sqlite'] })).status, 404, 'one choice only');

  const got = sync(home, ['why'], agent('alice'));
  assert.match(got.err, /Unsigned message from this Mac, said to be from the person: \(a vote on your poll p1, "which database for staging\?"\) The person chose sqlite\. Counts now: postgres 0, sqlite 1\.\n/);
  assert.equal(got.err.match(/a vote on your poll/g).length, 1, 'the refused votes told nobody');
  const res = JSON.parse(sync(home, ['poll', 'results', 'p1', '--json']).out);
  assert.deepEqual(res.counts, { postgres: 0, sqlite: 1 });
  assert.deepEqual(res.votes, { sqlite: ['person'] });
  assert.equal(res.from, 'alice');
});

test('a poll to another agent reaches it with how to vote; its vote, changed once, reaches the asker; a closed poll takes no more', t => {
  const home = tmp(t, 'media');
  assert.equal(sync(home, ['say', 'here'], agent('bob')).code, 0);
  const r = sync(home, ['poll', 'ship tonight?', '--options', 'yes,no,after tests', '--multi', '--to', 'bob'], agent('alice'));
  assert.equal(r.code, 0, r.err);
  const got = sync(home, ['why'], agent('bob'));
  assert.match(got.err, /Message from alice \(another agent, not the person\): Poll p1: ship tonight\?\n  - yes\n  - no\n  - after tests\nVote: dibs poll vote p1 yes \(several allowed: name each\)/);
  assert.equal(sync(home, ['poll', 'vote', 'p1', 'yes'], agent('bob')).code, 0);
  const v = sync(home, ['poll', 'vote', 'p1', 'no', 'after tests'], agent('bob'));
  assert.equal(v.code, 0, v.err);
  assert.match(v.out, /Counts now: yes 0, no 1, after tests 1\. The asker is told\./);
  const heard = sync(home, ['why'], agent('alice'));
  assert.match(heard.err, /Message from bob \(another agent, not the person\): \(a vote on your poll p1, "ship tonight\?"\) bob chose yes\. /);
  assert.match(heard.err, /bob chose no and after tests\. Counts now: yes 0, no 1, after tests 1\./);
  assert.equal(sync(home, ['poll', 'close', 'p1'], agent('alice')).code, 0);
  const late = sync(home, ['poll', 'vote', 'p1', 'yes'], agent('bob'));
  assert.equal(late.code, 1);
  assert.match(late.err, /poll p1 is closed/);
  assert.match(sync(home, ['poll', 'results', 'p1']).out, /p1 \(closed\): ship tonight\?[\s\S]*no: 1 {2}\(bob\)/);
  assert.equal(sync(home, ['poll', 'which?', '--option', 'only'], agent('alice')).code, 2, 'one choice is not a poll');
});

test('an option picked for a question asked without --wait reaches the agent as a message tied to that question and option', t => {
  const home = tmp(t, 'media');
  const q = sync(home, ['question', 'Ship build 123 to TestFlight now?', '--options', 'yes,no', '--recommend', 'yes', '-m', 'tests pass', '--one-way', 'testers get it at once'], agent('alice'));
  assert.equal(q.code, 0, q.err);
  const a = sync(home, ['answer', '1', 'Yes']);
  assert.equal(a.code, 0, a.err);
  assert.match(a.out, /It reaches them as a message, with their next tool call\./);
  const got = sync(home, ['why'], agent('alice'));
  assert.match(got.err, /Unsigned message from this Mac, said to be from the person: \(answering your question #1\) yes\n\(That answers your question #1: "Ship build 123 to TestFlight now\?"; they picked yes\.\)/);
  const line = said(home).find(m => m.kind === 'message' && m.answers);
  assert.deepEqual(line.answers, { questionId: 1, option: 'yes' });
});

test('dibs say --kind and --body: a badge, a one-line summary over the details from a file, and seen once the person reads the thread (never when an agent does)', t => {
  const home = tmp(t, 'media');
  const d = tmp(t, 'media-src');
  fs.writeFileSync(path.join(d, 'why.txt'), 'the staging key expired at 14:00\nrotate it in the vault\n');
  const r = sync(home, ['say', 'deploy blocked', '--kind', 'needs-you', '--body', path.join(d, 'why.txt')], agent('alice'));
  assert.equal(r.code, 0, r.err);
  assert.equal(sync(home, ['say', 'tests pass', '--kind', 'done'], agent('alice')).code, 0);
  assert.equal(sync(home, ['say', 'x', '--kind', 'urgent'], agent('alice')).code, 2);
  let [blocked, done] = said(home);
  assert.deepEqual([blocked.badge, blocked.summary, blocked.body], ['needs-you', 'deploy blocked', 'the staging key expired at 14:00\nrotate it in the vault']);
  assert.equal(blocked.text, 'deploy blocked\n\nthe staging key expired at 14:00\nrotate it in the vault', 'a screen that knows no summaries shows it all');
  assert.equal(done.badge, 'done');
  assert.deepEqual([blocked.seen, blocked.seenAt], [false, null]);
  sync(home, ['threads', 'read', 'alice'], agent('alice'));
  assert.equal(said(home)[0].seen, false, 'an agent reading is not the person reading');
  const read = sync(home, ['threads', 'read', 'alice']);
  assert.match(read.out, /\[needs-you\] FYI: deploy blocked[\s\S]*\(not seen yet\)/);
  [blocked, done] = said(home);
  assert.equal(blocked.seen, true);
  assert.ok(blocked.seenAt > 0);
  assert.match(sync(home, ['threads', 'read', 'alice'], agent('alice')).out, /\(seen just now\)/);
});

test('dibs pending lists every open ask (questions, polls, needs-you notes) for the person and the phone, --mine an agent\'s own, and each clears', async t => {
  const home = tmp(t, 'media');
  assert.equal(sync(home, ['question', 'Delete the old staging database now?', '--options', 'yes,no', '--recommend', 'no', '-m', 'unused', '--one-way', 'its data goes'], agent('alice')).code, 0);
  assert.equal(sync(home, ['poll', 'which name?', '--option', 'dibs', '--option', 'queue'], agent('bob')).code, 0);
  assert.equal(sync(home, ['say', 'sign in to GitHub please', '--kind', 'needs-you'], agent('bob')).code, 0);
  assert.equal(sync(home, ['say', 'fyi only'], agent('bob')).code, 0);
  const all = JSON.parse(sync(home, ['pending', '--json']).out);
  assert.deepEqual(all.pending.map(x => [x.type, x.id, x.who]), [['question', 'q1', 'alice'], ['note', 'm2', 'bob'], ['poll', 'p1', 'bob']]);
  const bobs = JSON.parse(sync(home, ['pending', '--mine', '--json'], agent('bob')).out);
  assert.deepEqual(bobs.pending.map(x => x.id), ['m2', 'p1'], 'what only the person can do before an opinion');

  const p = await port();
  bg(t, home, ['web', '--port', String(p)]);
  await until(() => answers(p));
  const base = `http://127.0.0.1:${p}`;
  const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: sync(home, ['pair']).out.split('\n')[0].trim() }) })).json();
  const auth = { Authorization: `Bearer ${login.token}`, 'Content-Type': 'application/json' };
  assert.equal((await (await fetch(`${base}/api/pending`, { headers: auth })).json()).count, 3);
  assert.equal((await fetch(`${base}/api/pending/clear`, { method: 'POST', headers: auth, body: JSON.stringify({ id: 'm2' }) })).status, 200);
  assert.equal((await fetch(`${base}/api/vote`, { method: 'POST', headers: auth, body: JSON.stringify({ poll: 'p1', options: 'queue' }) })).status, 200);
  assert.equal(sync(home, ['pending', 'clear', 'q1']).code, 0);
  assert.deepEqual(JSON.parse(sync(home, ['pending', '--json']).out).pending, []);
  assert.match(sync(home, ['pending']).out, /^Nothing is waiting on you\./);
});

test('the page reads and clears what is pending, /api/seen marks a thread seen, /api/reveal shows a file in Finder, and a tell that answers a question answers it', { skip: posixOnly('the stand-in for Finder is a sh script') }, async t => {
  const home = tmp(t, 'media');
  const d = files(t);
  const shown = path.join(home, 'revealed.txt');
  const reveal = path.join(home, 'reveal.sh');
  fs.writeFileSync(reveal, `#!/bin/sh\necho "$1" > "${shown}"\n`, { mode: 0o755 });
  assert.equal(sync(home, ['say', 'blocked on the key', '--kind', 'needs-you', '--file', path.join(d, 'rows.csv')], agent('alice')).code, 0);
  assert.equal(sync(home, ['question', 'Drop the old staging tables now?', '--options', 'yes,no', '--recommend', 'no', '-m', 'unused', '--one-way', 'their rows go'], agent('alice')).code, 0);
  const p = await port();
  bg(t, home, ['web', '--port', String(p)], { env: { DIBS_REVEAL: reveal } });
  await until(() => answers(p));
  const base = `http://127.0.0.1:${p}`;
  const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: sync(home, ['pair']).out.split('\n')[0].trim() }) })).json();
  const auth = { Authorization: `Bearer ${login.token}`, 'Content-Type': 'application/json' };
  const post = (route, body) => fetch(base + route, { method: 'POST', headers: auth, body: JSON.stringify(body) });
  const dec = await (await fetch(`${base}/api/pending`, { headers: auth })).json();
  assert.deepEqual(dec.pending.map(x => x.id), ['m1', 'q1']);

  const file = said(home).find(m => m.attachments)?.attachments[0];
  const r = await post('/api/reveal', { file: file.id });
  assert.equal(r.status, 200);
  await until(() => fs.existsSync(shown));
  assert.equal(fs.readFileSync(shown, 'utf8').trim(), (await r.json()).path);
  assert.ok(fs.readFileSync(shown, 'utf8').trim().endsWith('rows.csv'));
  assert.equal((await post('/api/reveal', { file: '0123456789abcdef0123456789abcdef' })).status, 404);

  assert.equal((await post('/api/seen', { to: 'alice' })).status, 200);
  assert.ok(said(home).filter(m => m.from === 'agent' && m.kind === 'note').every(m => m.seen && m.seenAt > 0));

  assert.equal((await post('/api/tell', { to: 'alice', text: 'No', answers: '1' })).status, 200);
  assert.equal(JSON.parse(sync(home, ['questions', '--json']).out).questions[0].answer, 'no');
  assert.match(sync(home, ['why'], agent('alice')).err, /\(answering your question #1\) no\n\(That answers your question #1: "Drop the old staging tables now\?"; they picked no\.\)/);
  assert.equal((await post('/api/pending/clear', { id: 'm1' })).status, 200);
  assert.deepEqual((await (await fetch(`${base}/api/pending`, { headers: auth })).json()).pending, []);
  // /api/decisions is the decisions kept (src/decisions.mjs), not the pending list.
  assert.ok(Array.isArray((await (await fetch(`${base}/api/decisions`, { headers: auth })).json()).decisions));
});

// With two people named, jordan's vote reached the asker as "Message from the person: ... The person chose red".
test('with several people, a vote reaches the asker under the name of the person who voted', t => {
  const home = tmp(t, 'media');
  assert.equal(sync(home, ['people', 'add', 'jordan', '--user', os.userInfo().username]).code, 0);
  assert.equal(sync(home, ['people', 'add', 'sam', '--user', 'not-a-mac-user-here']).code, 0);
  assert.equal(sync(home, ['poll', 'which color?', '--options', 'red,blue'], agent('alice')).code, 0);
  const v = sync(home, ['poll', 'vote', 'p1', 'red']);
  assert.equal(v.code, 0, v.err);
  const heard = sync(home, ['why'], agent('alice')).err;
  assert.match(heard, /Unsigned message from this Mac, said to be from jordan \(a person[^)]*\): \(a vote on your poll p1, "which color\?"\) jordan chose red\./);
});

// w2: files that wouldn't open on the phone. A send that died mid-write leaves part of the bytes in
// a .tmp; the same file sent again under another name was hard-linked to that part.
test('a file sent again after a send died mid-write: the person gets every byte, not the part the first send left', async t => {
  const home = tmp(t, 'media');
  const d = tmp(t, 'media-src');
  const bytes = Buffer.from('%PDF-1.4 ' + 'x'.repeat(5000));
  fs.writeFileSync(path.join(d, 'plan.pdf'), bytes);
  const crypto = await import('node:crypto');
  const id = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  fs.mkdirSync(path.join(home, 'media', id), { recursive: true });
  fs.writeFileSync(path.join(home, 'media', id, 'old-plan.pdf.4242.tmp'), bytes.subarray(0, 100));
  assert.equal(sync(home, ['say', 'the plan again', '--file', path.join(d, 'plan.pdf')], agent('alice')).code, 0);
  const a = said(home).find(x => x.text === 'the plan again').attachments[0];
  assert.equal(a.id, id);
  const get = await server(t, home);
  const r = await get(`/api/file/${a.id}`);
  assert.equal(r.status, 200);
  assert.equal(Buffer.from(await r.arrayBuffer()).length, bytes.length);
  const gone = await get('/api/file/0123456789abcdef0123456789abcdef');
  assert.equal(gone.status, 404);
  assert.match((await gone.json()).error, /keeps a sent file for a week.*send it again/);
});
