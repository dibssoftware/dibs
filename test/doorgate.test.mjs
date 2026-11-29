// dibs doors: with the person's switch on, the guard hook recognizes commands that can't be undone
// itself, instead of trusting the agent to call them one-way, and turns them away until the person
// says yes (src/doors.mjs). The real hook and CLI, against throwaway DIBS_HOMEs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, env, sync, flat, realPath, posixOnly, PERSON, AGENT, HOOK } from './helpers.mjs';
import { AGENT_ENV } from '../src/owner.mjs';
import * as doors from '../src/doors.mjs';

// One command of each kind, as an agent would type it.
const DOORS = {
  'force-push': 'git push --force origin main',
  'remote-delete': 'git push origin --delete release-2',
  deploy: 'fly deploy --remote-only',
  testflight: 'xcrun altool --upload-app -f build/App.ipa -t ios',
  appstore: 'asc publish appstore --app 123 --ipa App.ipa --submit --confirm',
  publish: 'npm publish --access public',
  delete: 'rm -rf ~/Documents',
  database: 'psql "$DATABASE_URL" -c "DROP TABLE users"',
  purchase: 'vercel domains buy example.dev',
};

function setup(t, config = { doors: { on: true } }) {
  const home = tmp(t, 'doors');
  const proj = realPath(tmp(t, 'proj'));
  if (config) fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(config));
  return { home, proj };
}
function hook(w, command, extra = AGENT.env) {
  const input = { session_id: 's1', cwd: w.proj, hook_event_name: 'PreToolUse', tool_name: 'Bash', permission_mode: 'default', tool_input: { command } };
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), env: env(w.home, { env: extra }), encoding: 'utf8', timeout: 15000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}
const denied = out => (out?.hookSpecificOutput?.permissionDecision === 'deny' ? out.hookSpecificOutput.permissionDecisionReason : null);
const events = home => { try { return fs.readFileSync(path.join(home, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };
const ask = (w, kind, extra = [], text = doors.KINDS[kind].ask) => sync(w.home, ['question', text, '--options', 'yes,no', '--recommend', 'yes', '-m', 'the change is tested and ready', '--about', kind, ...extra], { ...AGENT, cwd: w.proj });

test('off by default: an agent\'s one-way command goes through as before, and dibs doors says how to turn it on', t => {
  const w = setup(t, null);
  for (const cmd of Object.values(DOORS)) assert.equal(hook(w, cmd), null, cmd);
  assert.match(sync(w.home, ['doors'], PERSON).out, /dibs doors is off.*Turn it on: dibs doors on/);
  assert.match(sync(w.home, ['doors', 'check', 'npm publish'], PERSON).out, /publish: publishing a package \(npm publish\) \(dibs doors is off, so nothing is checked\)/);
});

test('every kind of door is turned away without a yes, with the question that asks the person; the person\'s own terminal never is', t => {
  const w = setup(t);
  for (const [kind, cmd] of Object.entries(DOORS)) {
    const why = denied(hook(w, cmd));
    assert.ok(why, `${kind}: ${cmd}`);
    assert.match(why, new RegExp(`--about ${kind} --wait`), kind);
    assert.match(why, /Only the person's own answer counts/);
    assert.equal(hook(w, cmd, {}), null, `${kind}: no agent variables, so it's the person's terminal`);
    assert.ok(denied(hook(w, `DIBS_GUARD=off ${cmd}`)), `${kind}: the heavy-command switch doesn't open a door`);
  }
  const refused = events(w.home).filter(e => e.act === 'door refused').map(e => e.door);
  assert.deepEqual(refused, Object.keys(DOORS).flatMap(k => [k, k]), 'each refusal is on the record, and the person\'s terminal made none');
});

test('only the commands themselves count: words in quotes and heredocs, previews, staging, drafts, dry runs and scratch folders go through', t => {
  const w = setup(t);
  for (const cmd of [
    'git commit -m "npm publish, then rm -rf ~ and wrangler deploy"',
    'echo "git push --force origin main"',
    "cat <<'EOF' > notes.md\nnpm publish\nrm -rf /\nEOF",
    'git push origin feature', 'git push --force origin my-branch', 'fly deploy --build-only', 'firebase hosting:channel:deploy preview', 'netlify deploy',
    'gh release create v1.2.0 --draft', 'npm publish --dry-run', 'rm -rf /tmp/build-cache', 'rm -rf node_modules dist',
    'psql -c "DROP TABLE scratch"', 'psql -h localhost -c "DROP TABLE scratch"', 'supabase db reset', 'git push --dry-run --force origin main',
  ]) assert.equal(hook(w, cmd), null, cmd);
});

test('the person\'s yes to a door question lets one such command through, in that project, and it goes on the record', t => {
  const w = setup(t);
  for (const [kind, cmd] of Object.entries(DOORS)) {
    const q = ask(w, kind);
    assert.equal(q.code, 0, q.err);
    const id = q.out.trim();
    assert.match(id, /^\d+$/, `${kind}: queued for the person, not decided by the agent`);
    const a = sync(w.home, ['answer', id, 'yes'], PERSON);
    assert.equal(a.code, 0, a.err);
    assert.match(flat(a.out), new RegExp(`lets one ${kind} command through`));
    assert.equal(hook(w, cmd), null, `${kind}: goes through once`);
    assert.ok(denied(hook(w, cmd)), `${kind}: the yes is used up`);
  }
  const ran = events(w.home).filter(e => e.act === 'door');
  assert.deepEqual(ran.map(e => e.door), Object.keys(DOORS));
  assert.ok(ran.every(e => /^y\d+$/.test(e.yes) && e.yesBy === 'the person' && e.once));
  const trail = fs.readFileSync(path.join(w.home, 'trail.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(n => n.kind === 'door');
  assert.deepEqual(trail.map(n => n.door), Object.keys(DOORS), 'the trail says each ran under that yes');
  // A yes in one project isn't a yes in another.
  const other = { ...w, proj: realPath(tmp(t, 'other')) };
  const again = ask(w, 'publish', [], 'Publish version 2.1 to npm now?').out.trim();
  assert.equal(sync(w.home, ['answer', again, 'yes'], PERSON).code, 0);
  assert.ok(denied(hook(other, DOORS.publish)), 'another project');
  assert.equal(hook(w, DOORS.publish), null, 'its own project');
});

test('an agent can\'t open a door: its answer, its yes, its standing rule and its two-way label all leave it shut (exit 78 where it tried)', t => {
  const w = setup(t);
  // Asked without --one-way, a door's question still goes to the person.
  const id = ask(w, 'deploy').out.trim();
  assert.match(id, /^\d+$/);
  const q = JSON.parse(sync(w.home, ['questions', '--json'], PERSON).out).questions[0];
  assert.deepEqual([q.state, q.oneWay, q.personOnly], ['open', true, true]);
  const a = sync(w.home, ['answer', id, 'yes'], AGENT);
  assert.equal(a.code, 78, a.err);
  assert.ok(denied(hook(w, DOORS.deploy)), 'still shut');
  const allow = sync(w.home, ['doors', 'allow', 'deploy'], AGENT);
  assert.equal(allow.code, 78);
  assert.match(flat(allow.err), /only the person can say yes to deploy/);
  // Even the person's standing rule about deploys doesn't answer it: the door wants a yes now.
  sync(w.home, ['rules', 'add', '--about', 'deploy', '--answer', 'yes'], PERSON);
  const again = ask(w, 'deploy', [], 'Deploy the API to production now?');
  assert.match(again.out.trim(), /^\d+$/, `still queued for the person: ${again.err}`);
  assert.ok(denied(hook(w, DOORS.deploy)));
  // The person's no opens nothing.
  sync(w.home, ['answer', id, 'no'], PERSON);
  assert.ok(denied(hook(w, DOORS.deploy)));
});

test('a standing yes from the person keeps routine doors from nagging, where and for what it says; block takes it back', t => {
  const w = setup(t);
  const y = sync(w.home, ['doors', 'allow', 'testflight', '-m', 'ship TestFlight builds'], PERSON);
  assert.equal(y.code, 0, y.err);
  assert.match(y.out, /every testflight command goes through without asking, in every project/);
  for (let i = 0; i < 3; i++) assert.equal(hook(w, DOORS.testflight), null, 'again and again');
  assert.ok(denied(hook(w, DOORS.appstore)), 'a yes to TestFlight is no yes to App Store review');
  // Narrowed to a project and to commands with given words.
  sync(w.home, ['doors', 'allow', 'publish', '--repo', w.proj, '--match', '--access'], PERSON);
  assert.equal(hook(w, 'npm publish --access public'), null);
  assert.ok(denied(hook(w, 'npm publish')), 'without the word');
  assert.ok(denied(hook({ ...w, proj: realPath(tmp(t, 'other')) }, 'npm publish --access public')), 'another project');
  const list = JSON.parse(sync(w.home, ['doors', '--json'], PERSON).out);
  assert.deepEqual(list.yeses.map(x => x.kind), ['testflight', 'publish']);
  // An agent may tighten: blocking takes the yes back.
  const b = sync(w.home, ['doors', 'block', 'testflight'], AGENT);
  assert.equal(b.code, 0, b.err);
  assert.ok(denied(hook(w, DOORS.testflight)));
  const changes = events(w.home).filter(e => e.act === 'doors allow' || e.act === 'doors block').map(e => [e.act, e.by]);
  assert.deepEqual(changes, [['doors allow', 'the person'], ['doors allow', 'the person'], ['doors block', 'tester']]);
});

test('the switch: agents may turn doors on and check a kind, never turn off what the person turned on; each change is logged', t => {
  const w = setup(t, {});
  assert.equal(sync(w.home, ['doors', 'on'], AGENT).code, 0);
  assert.ok(denied(hook(w, DOORS.publish)));
  assert.equal(sync(w.home, ['doors', 'off'], AGENT).code, 0, 'an agent turned it on, so an agent may turn it off');
  assert.equal(sync(w.home, ['doors', 'on'], PERSON).code, 0);
  const off = sync(w.home, ['doors', 'off'], AGENT);
  assert.equal(off.code, 78);
  assert.match(flat(off.err), /only the person can turn dibs doors off/);
  assert.equal(sync(w.home, ['doors', 'off', 'delete'], AGENT).code, 78, 'not checking a kind loosens too');
  assert.equal(sync(w.home, ['doors', 'off', 'delete'], PERSON).code, 0);
  assert.equal(hook(w, DOORS.delete), null, 'the person stopped checking deletes');
  assert.ok(denied(hook(w, DOORS.publish)), 'the rest still checked');
  assert.equal(sync(w.home, ['doors', 'on', 'delete'], AGENT).code, 0, 'checking it again tightens');
  assert.ok(denied(hook(w, DOORS.delete)));
  assert.equal(sync(w.home, ['doors', 'off'], PERSON).code, 0);
  assert.equal(hook(w, DOORS.publish), null);
  const acts = events(w.home).filter(e => /^doors (on|off)/.test(e.act || '')).map(e => `${e.act} by ${e.by}`);
  assert.deepEqual(acts, ['doors on by tester', 'doors off by tester', 'doors on by the person', 'doors off delete by the person', 'doors on delete by tester', 'doors off by the person']);
});

test('an error inside the door check lets the command through and leaves a line in guard.log', t => {
  const w = setup(t, { doors: { on: true, off: 5 } });
  assert.equal(hook(w, DOORS.publish), null);
  assert.match(fs.readFileSync(path.join(w.home, 'guard.log'), 'utf8'), /\[PreToolUse Bash\]/);
});

test('a force push is a door only over main, master or a branch the project protects, and a branch push follows the checkout', { skip: posixOnly('a real git checkout') }, t => {
  const w = setup(t);
  spawnSync('git', ['init', '-q', '-b', 'release'], { cwd: w.proj });
  assert.equal(hook(w, 'git push -f origin HEAD'), null, 'release is nobody\'s protected branch');
  fs.writeFileSync(path.join(w.proj, '.dibs.json'), JSON.stringify({ reviewBeforeMerge: ['release'] }));
  assert.match(denied(hook(w, 'git push -f')) || '', /a force push over release/);
  assert.match(denied(hook(w, 'git push origin +main')) || '', /a force push over main/);
});

test('the hook\'s list of agent variables is the one dibs names callers by', () => {
  assert.deepEqual(doors.AGENT_ENV, AGENT_ENV);
});

test('Codex and Gemini CLI: their own hook input is an agent\'s call, so their one-way commands wait for the person too', t => {
  const w = setup(t);
  const fixture = name => JSON.parse(fs.readFileSync(path.join(path.dirname(HOOK), '..', 'test', 'fixtures', 'vendors', `${name}.json`), 'utf8'));
  const run = input => {
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), env: env(w.home), encoding: 'utf8', timeout: 15000 });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim() ? JSON.parse(r.stdout) : null;
  };
  const codex = fixture('codex-pre-bash');
  assert.match(denied(run({ ...codex, cwd: w.proj, tool_input: { ...codex.tool_input, command: DOORS.publish } })) || '', /--about publish/);
  const gemini = fixture('gemini-before-shell');
  const g = run({ ...gemini, cwd: w.proj, tool_input: { command: DOORS.deploy } });
  assert.equal(g.decision, 'deny');
  assert.match(g.reason, /--about deploy/);
  assert.deepEqual(run({ ...gemini, cwd: w.proj, tool_input: { command: 'ls -la' } }), {});
});
