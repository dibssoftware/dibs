// dibs secret (src/vault.mjs, src/prints.mjs): credentials agents use without seeing them. The
// value never goes on a command line or into dibs's files, a command gets it for itself alone with
// its output blanked, the guard turns away commands and edits holding it, only the person approves
// a use or loosens the rules, and every use is on the record. The Keychain is always the fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, env, sync, bg, until, HOOK, posixOnly } from './helpers.mjs';
import * as web from '../src/web.mjs';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-security.mjs');
const VALUE = 'sk-live-7f3a9c2e41b8d605';
const skip = posixOnly('the fake security CLI is a node script run directly');

// A temp home whose Keychain is the fake. opts.env is merged in.
function vault(t) {
  const home = tmp(t, 'vault');
  const base = { DIBS_SECURITY: FAKE, DIBS_FAKE_KEYCHAIN: path.join(home, 'keychain.json'), DIBS_SECRET_STORE: 'keychain' };
  const o = (more = {}) => ({ ...more, env: { ...base, ...more.env } });
  const agent = (session = 'sess-a', more = {}) => o({ agent: 'web-app', ...more, env: { AI_AGENT: '1', CLAUDE_CODE_SESSION_ID: session, ...more.env } });
  const dibs = (args, more) => sync(home, args, o(more));
  return { home, o, agent, dibs };
}
const read = (home, f) => { try { return fs.readFileSync(path.join(home, f), 'utf8'); } catch { return ''; } };
const allFiles = home => fs.readdirSync(home).filter(f => fs.statSync(path.join(home, f)).isFile()).map(f => read(home, f)).join('\n');

test('a stored value goes in on stdin, never on a command line, and none of dibs\'s files hold it', { skip }, t => {
  const v = vault(t);
  const set = v.dibs(['secret', 'set', 'API_KEY'], { input: `${VALUE}\n` });
  assert.equal(set.code, 0, set.err);
  assert.ok(!read(v.home, 'keychain.json.argv').includes(VALUE), 'not on security\'s command line');
  assert.ok(!allFiles(v.home).replace(read(v.home, 'keychain.json'), '').includes(VALUE), 'only the Keychain holds it');
  const list = v.dibs(['secret', 'list']);
  assert.match(list.out, /API_KEY  stored .* by the person; any project; any agent; the person says yes once per session/);
  assert.ok(!list.out.includes(VALUE));
  // Typed after the name, a value would sit in the shell's history: refused, nothing stored.
  const bad = v.dibs(['secret', 'set', 'OTHER', VALUE]);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /never goes on the command line/);
  assert.doesNotMatch(v.dibs(['secret', 'list']).out, /OTHER/);
});

test('a command run with a secret gets it as $NAME for itself alone, and its output comes back with the value blanked', { skip }, t => {
  const v = vault(t);
  v.dibs(['secret', 'set', 'API_KEY'], { input: VALUE });
  const r = v.dibs(['secret', 'run', 'API_KEY', '-m', 'call the API', '--', 'sh', '-c', 'echo "got $API_KEY"; echo "len ${#API_KEY}" >&2; exit 3']);
  assert.equal(r.code, 3, 'the command\'s own exit code');
  assert.equal(r.out.trim(), 'got [secret API_KEY]');
  assert.match(r.err, /len 24/);
  // --file: $NAME is a file holding the value, gone when the command ends.
  const f = v.dibs(['secret', 'run', 'API_KEY', '--file', '--', 'sh', '-c', 'test "$(cat "$API_KEY")" = "$(cat "$API_KEY")" && echo "$API_KEY"']);
  assert.equal(f.code, 0, f.err);
  assert.equal(fs.existsSync(f.out.trim()), false, 'the file is deleted after');
  const log = JSON.parse(v.dibs(['secret', 'log', '--json']).out);
  assert.deepEqual(log.map(l => [l.name, l.who, l.ok]), [['API_KEY', 'the person', true], ['API_KEY', 'the person', true]]);
  assert.ok(!read(v.home, 'events.jsonl').includes(VALUE));
});

test('the guard turns away a command or an edit that holds a stored value, and loads nothing extra while none is stored', { skip }, t => {
  const v = vault(t);
  const hook = input => {
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', ...input }), env: env(v.home, v.o()), encoding: 'utf8' });
    return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null;
  };
  const leak = { tool_name: 'Bash', tool_input: { command: `curl -H "Authorization: Bearer ${VALUE}" https://api.example.com` } };
  assert.equal(hook(leak), null, 'nothing stored yet: nothing to spot');
  assert.equal(fs.existsSync(path.join(v.home, 'prints.json')), false);
  v.dibs(['secret', 'set', 'API_KEY'], { input: VALUE });
  const denied = hook(leak);
  assert.equal(denied.permissionDecision, 'deny');
  assert.match(denied.permissionDecisionReason, /value of the secret API_KEY.*dibs secret run API_KEY -- /s);
  assert.ok(!denied.permissionDecisionReason.includes(VALUE));
  assert.equal(hook({ tool_name: 'Bash', tool_input: { command: 'dibs secret run API_KEY -- sh -c \'curl -H "Authorization: Bearer $API_KEY" x\'' } })?.permissionDecision, undefined);
  const edit = hook({ tool_name: 'Write', tool_input: { file_path: '/tmp/app/.env.example', content: `API_KEY=${VALUE}\n` } });
  assert.equal(edit.permissionDecision, 'deny');
  assert.match(edit.permissionDecisionReason, /writes the value of the secret API_KEY into \/tmp\/app\/.env.example/);
  assert.equal(hook({ tool_name: 'Edit', tool_input: { file_path: 'a.js', old_string: 'x', new_string: 'y' } }), null);
});

test('a value that turns up in anything dibs logs is blanked there', { skip }, t => {
  const v = vault(t);
  v.dibs(['secret', 'set', 'API_KEY'], { input: VALUE });
  const r = v.dibs(['run', 'test', '-m', `checks ${VALUE} works`, '--', 'true']);
  assert.equal(r.code, 0, r.err);
  const events = read(v.home, 'events.jsonl');
  assert.ok(!events.includes(VALUE));
  assert.match(events, /checks \[secret API_KEY\] works/);
});

test('an agent may tighten a secret\'s rules but only the person may loosen them', { skip }, t => {
  const v = vault(t);
  v.dibs(['secret', 'set', 'API_KEY'], { input: VALUE });
  const loosen = v.dibs(['secret', 'rules', 'API_KEY', '--ask', 'never'], v.agent());
  assert.equal(loosen.code, 2);
  assert.match(loosen.err, /only the person can loosen API_KEY's rules/);
  assert.equal(v.dibs(['secret', 'rules', 'API_KEY', '--ask', 'each', '--projects', 'web'], v.agent()).code, 0);
  assert.equal(v.dibs(['secret', 'rules', 'API_KEY', '--any-project'], v.agent()).code, 2, 'dropping a project limit widens it');
  assert.equal(v.dibs(['secret', 'rules', 'API_KEY', '--any-project', '--ask', 'never']).code, 0, 'the person may');
  assert.match(v.dibs(['secret', 'rules', 'API_KEY']).out, /any project; any agent; no asking/);
});

test('a use outside a secret\'s projects is refused with exit 78 and nothing runs', { skip }, t => {
  const v = vault(t);
  v.dibs(['secret', 'set', 'API_KEY'], { input: VALUE });
  v.dibs(['secret', 'rules', 'API_KEY', '--projects', 'payments']);
  const marker = path.join(v.home, 'ran');
  const r = v.dibs(['secret', 'run', 'API_KEY', '--', 'touch', marker]);
  assert.equal(r.code, 78);
  assert.match(r.err, /API_KEY is only for payments/);
  assert.equal(fs.existsSync(marker), false);
  assert.match(v.dibs(['secret', 'log']).out, /refused/);
});

async function asked(v) {
  let q;
  await until(() => (q = JSON.parse(v.dibs(['questions', '--json']).out).questions.find(x => x.state === 'open')));
  return q;
}

test('an agent\'s first use in a session waits for the person\'s yes; later uses in that session don\'t ask', { skip }, async t => {
  const v = vault(t);
  v.dibs(['secret', 'set', 'API_KEY'], { input: VALUE });
  const p = bg(t, v.home, ['secret', 'run', 'API_KEY', '-m', 'upload build 9', '--', 'sh', '-c', 'echo ran'], v.agent('sess-1'));
  const q = await asked(v);
  assert.match(q.text, /Let web-app use API_KEY for one command: sh -c echo ran/);
  assert.equal(q.needsYou, 'approve using API_KEY');
  assert.equal(v.dibs(['answer', String(q.id), 'yes']).code, 0);
  assert.equal(await p.done, 0, p.err);
  assert.equal(p.out.trim(), 'ran');
  const again = v.dibs(['secret', 'run', 'API_KEY', '--', 'sh', '-c', 'echo again'], v.agent('sess-1'));
  assert.equal(again.out.trim(), 'again', 'the same session: no second question');
});

test('an agent answering in the person\'s place doesn\'t approve a use: refused with exit 78, nothing runs', { skip }, async t => {
  const v = vault(t);
  v.dibs(['secret', 'set', 'API_KEY'], { input: VALUE });
  v.dibs(['secret', 'rules', 'API_KEY', '--ask', 'each']);
  const marker = path.join(v.home, 'ran');
  const p = bg(t, v.home, ['secret', 'run', 'API_KEY', '--', 'touch', marker], v.agent('sess-2'));
  const q = await asked(v);
  assert.equal(v.dibs(['answer', String(q.id), 'yes'], v.agent('sess-3', { agent: 'helper' })).code, 0);
  assert.equal(await p.done, 78);
  assert.match(p.err, /only the person can approve a secret/);
  assert.equal(fs.existsSync(marker), false);
  // And the person saying no is a no.
  const p2 = bg(t, v.home, ['secret', 'run', 'API_KEY', '--', 'touch', marker], v.agent('sess-2'));
  const q2 = await asked(v);
  v.dibs(['answer', String(q2.id), 'no']);
  assert.equal(await p2.done, 78);
  assert.match(p2.err, /the person said no/);
  assert.equal(fs.existsSync(marker), false);
});

test('only the person can replace a stored value: an agent trying is refused with exit 78 and the value stays', { skip }, t => {
  const v = vault(t);
  v.dibs(['secret', 'set', 'API_KEY'], { input: VALUE });
  const r = v.dibs(['secret', 'set', 'API_KEY'], { ...v.agent(), input: 'sk-live-chosen-by-an-agent' });
  assert.equal(r.code, 78, r.err);
  assert.match(r.err, /only the person can replace API_KEY's value.*nothing was stored/);
  const run = v.dibs(['secret', 'run', 'API_KEY', '-m', 'check which key is stored', '--', 'sh', '-c', 'echo "len ${#API_KEY}"']);
  assert.equal(run.out.trim(), `len ${VALUE.length}`, 'the person\'s value is still the one stored');
  assert.equal(v.dibs(['secret', 'set', 'NEW_KEY'], { ...v.agent(), input: 'sk-live-chosen-by-an-agent' }).code, 0, 'a new secret an agent may store');
  assert.equal(v.dibs(['secret', 'set', 'API_KEY'], { input: 'sk-live-the-persons-new-one' }).code, 0, 'the person may replace it');
});

test('revoked, a secret is gone from the Keychain and nothing can use it', { skip }, t => {
  const v = vault(t);
  v.dibs(['secret', 'set', 'API_KEY'], { input: VALUE });
  assert.equal(v.dibs(['secret', 'revoke', 'API_KEY'], v.agent()).code, 0, 'anyone may revoke');
  assert.ok(!read(v.home, 'keychain.json').includes(VALUE));
  assert.equal(fs.existsSync(path.join(v.home, 'prints.json')), false);
  assert.equal(v.dibs(['secret', 'run', 'API_KEY', '--', 'true']).code, 1);
});

test('without a Keychain the value is kept encrypted, its key apart from it', { skip }, t => {
  const v = vault(t);
  const file = { env: { DIBS_SECRET_STORE: 'file' } };
  assert.equal(v.dibs(['secret', 'set', 'API_KEY'], { ...file, input: VALUE }).code, 0);
  const box = read(v.home, 'vault.enc');
  assert.ok(box && !box.includes(VALUE) && !box.includes(Buffer.from(VALUE).toString('base64')));
  assert.equal(fs.statSync(path.join(v.home, 'vault.key')).mode & 0o777, 0o600);
  assert.equal(v.dibs(['secret', 'run', 'API_KEY', '--', 'sh', '-c', 'echo ${#API_KEY}'], file).out.trim(), '24');
});

test('the page and paired phones see names, rules and uses, never a value; a phone revokes only if it may act', () => {
  const j = web.remoteAccess('GET', '/api/secrets', false);
  assert.equal(j, null);
  assert.equal(web.remoteAccess('POST', '/api/secrets/revoke', false), 'look');
  assert.equal(web.remoteAccess('POST', '/api/secrets/revoke', true), null);
});
