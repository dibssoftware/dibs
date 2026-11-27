// Review between agents (dibs review, src/reviews.mjs): an agent asks for a review of a branch,
// dibs picks another running agent to do it and tells it as a message from the author, the answer
// reaches the author, and a project that asks for reviews has the guard hook turn away merges into
// main that nobody approved (src/reviewgate.mjs). Real git repos, hooks run as Claude Code runs
// them, against throwaway DIBS_HOMEs and sessions folders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, env, sync, board, track, realPath, posixFile, HOME, HOOK } from './helpers.mjs';
import * as web from '../src/web.mjs';
import { recapNow } from '../src/recap.mjs';

const it = posixFile(test, 'the sessions stand in as sleep processes, and the repos use POSIX paths');
const owner = { env: { DIBS_OWNER: '1' } };
// An agent's call from inside a Claude Code session.
const as = session => ({ env: { AI_AGENT: '1', CLAUDE_CODE_SESSION_ID: session } });

function setup(t) {
  const home = tmp(t, 'review');
  const dir = path.join(home, 'sessions');
  fs.mkdirSync(dir);
  const opts = (o = {}) => ({ ...o, env: { DIBS_SESSIONS: dir, ...o.env } });
  return { home, dir, opts };
}
// A Claude Code session: its record, a live process standing for it, and a transcript saying where it works.
function agent(t, w, { session, name, cwd, status = 'busy' }) {
  const p = track(t, spawn('sleep', ['120'], { stdio: 'ignore' }));
  fs.writeFileSync(path.join(w.dir, `${p.pid}.json`), JSON.stringify({ pid: p.pid, sessionId: session, name, status }));
  const proj = path.join(w.home, 'claude-projects', `-${name}`);
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, `${session}.jsonl`), `${JSON.stringify({ type: 'user', cwd, message: { role: 'user', content: 'hi' } })}\n`);
  return p;
}
// dibs listen running for a session, as listeners.json records it.
function listening(w, session, pid) {
  fs.writeFileSync(path.join(w.home, 'listeners.json'), JSON.stringify({ [`${session}|main`]: { pid, at: Date.now() } }));
}
const dibs = (w, agentName, args, o = {}) => sync(w.home, args, w.opts({ agent: agentName, ...o, env: { ...o.env } }));

const run = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
// A repo on main with a feature branch one commit ahead. rule: the .dibs.json main carries.
function repo(t, rule = null) {
  const d = realPath(tmp(t, 'repo'));
  run(d, 'init', '-q', '-b', 'main');
  run(d, 'config', 'user.email', 'a@example.com');
  run(d, 'config', 'user.name', 'A');
  fs.writeFileSync(path.join(d, 'app.js'), 'retry()\n');
  if (rule) fs.writeFileSync(path.join(d, '.dibs.json'), JSON.stringify(rule));
  run(d, 'add', '-A');
  run(d, 'commit', '-qm', 'start');
  run(d, 'checkout', '-qb', 'feature');
  fs.mkdirSync(path.join(d, 'src', 'net'), { recursive: true });
  fs.writeFileSync(path.join(d, 'src', 'net', 'retry.js'), 'while (true) retry()\n');
  run(d, 'add', '-A');
  run(d, 'commit', '-qm', 'retry forever');
  run(d, 'checkout', '-q', 'main');
  return d;
}
const sha = (d, ref) => run(d, 'rev-parse', ref);

function hook(w, input) {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), env: env(w.home, w.opts()), encoding: 'utf8', timeout: 15000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}
const bash = (session, cwd, command) => ({ session_id: session, cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', permission_mode: 'default', tool_input: { command } });
const told = (w, session) => hook(w, bash(session, '/', 'ls'))?.hookSpecificOutput?.additionalContext || '';
const denied = out => (out?.hookSpecificOutput?.permissionDecision === 'deny' ? out.hookSpecificOutput.permissionDecisionReason : null);
const events = home => { try { return fs.readFileSync(path.join(home, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; } };

it("a review goes to a running agent in the same repo, never the author; the request reads as the author's, and the author hears the approval", t => {
  const w = setup(t);
  const d = repo(t);
  // ios works in a worktree of the same repo: the same project, under another folder.
  const wt = path.join(path.dirname(d), `${path.basename(d)}-ios`);
  run(d, 'worktree', 'add', '-q', '-b', 'ios-work', wt);
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  agent(t, w, { session: 'sess-a', name: 'web-app', cwd: d });
  const api = agent(t, w, { session: 'sess-b', name: 'api', cwd: '/work/other-project' });
  agent(t, w, { session: 'sess-c', name: 'ios', cwd: wt });
  listening(w, 'sess-b', api.pid);

  const r = dibs(w, 'web-app', ['review', 'request', 'feature', '-m', 'does the retry loop ever stop?'], { ...as('sess-a'), cwd: d });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^r1 \(feature at [0-9a-f]{7}\) is with ios, who (knows .*?, )?works in the same repo, is working now/);
  const got = told(w, 'sess-c');
  assert.match(got, /Message from web-app \(another agent, not the person\): Review request r1: web-app asks you to review feature at [0-9a-f]{7} in .* \(1 file, 1 insertion\(\+\)\)\. What to look at: does the retry loop ever stop\?/);
  assert.match(got, new RegExp(`See it: git -C \\S+ diff ${sha(d, 'main').slice(0, 12)}\\.\\.${sha(d, 'feature').slice(0, 12)}`));
  assert.match(got, /Answer: dibs review approve r1 "what you checked", or dibs review changes r1 "what to change"/);
  assert.doesNotMatch(got, /Message from the person/);
  assert.equal(told(w, 'sess-b'), '', 'the listening agent in another project was passed over');

  const self = dibs(w, 'web-app', ['review', 'approve', 'r1', 'lgtm'], as('sess-a'));
  assert.equal(self.code, 1);
  assert.match(self.err, /you asked for r1, so another agent has to answer it/);
  assert.equal(dibs(w, 'web-app', ['review', 'check', 'feature'], { ...as('sess-a'), cwd: d }).code, 1, 'not approved yet');

  const ok = dibs(w, 'ios', ['review', 'approve', 'r1', 'the loop is bounded by the caller'], as('sess-c'));
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /^r1 approved\. web-app is told\./);
  assert.match(told(w, 'sess-a'), /Message from ios \(another agent, not the person\): ios approved r1 \(feature at [0-9a-f]{7}\): the loop is bounded by the caller\. Merge when you're ready\./);

  const check = dibs(w, 'web-app', ['review', 'check', 'feature'], { ...as('sess-a'), cwd: d });
  assert.equal(check.code, 0, check.err);
  assert.match(check.out, /is approved: r1 by ios/);
  const [x] = JSON.parse(dibs(w, 'viewer', ['review', 'list', '--json']).out).reviews;
  assert.deepEqual([x.id, x.state, x.from, x.reviewer, x.by, x.branch, x.head], ['r1', 'approved', 'web-app', 'ios', 'ios', 'feature', sha(d, 'feature').slice(0, 12)]);
  assert.equal(x.repo, undefined, 'no paths in what the screens get');
  assert.deepEqual(board(w.home, w.opts()).reviews.map(y => [y.id, y.state, y.by]), [['r1', 'approved', 'ios']]);
  const recap = JSON.parse(dibs(w, 'viewer', ['recap', '--json', '--since', '1h']).out);
  assert.deepEqual(recap.reviewed.map(y => [y.id, y.who, y.author, y.verdict, y.what, y.note]), [['r1', 'ios', 'web-app', 'approved', 'feature', 'the loop is bounded by the caller']]);
  assert.deepEqual(events(w.home).filter(e => e.kind === 'override' && e.act.startsWith('review')).map(e => [e.act, e.by]),
    [['review request', 'web-app'], ['review approve', 'ios']]);
});

it('with nobody else running, a request waits on the board; asked again, it goes to an agent that came along, and changes reach the author', t => {
  const w = setup(t);
  const d = repo(t);
  agent(t, w, { session: 'sess-a', name: 'web-app', cwd: d });
  const first = dibs(w, 'web-app', ['review', 'request'], { ...as('sess-a'), cwd: d, env: { ...as('sess-a').env } });
  assert.equal(first.code, 2, 'main checked out: nothing to review against main');
  assert.match(first.err, /main has nothing main doesn't/);
  const alone = dibs(w, 'web-app', ['review', 'request', 'main..feature'], { ...as('sess-a'), cwd: d });
  assert.equal(alone.code, 0, alone.err);
  assert.match(alone.out, /no other agent is working or listening here now, so nobody has it yet/);

  agent(t, w, { session: 'sess-b', name: 'api', cwd: '/work/other-project' });
  const again = dibs(w, 'web-app', ['review', 'request', 'main..feature', '-m', 'the loop'], { ...as('sess-a'), cwd: d });
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /^r1 .* is with api/, 'the same request, now with someone');
  assert.match(told(w, 'sess-b'), /Review request r1: web-app asks you to review feature/);
  assert.equal(JSON.parse(dibs(w, 'viewer', ['review', 'list', '--json', '--all']).out).reviews.length, 1);

  assert.equal(dibs(w, 'api', ['review', 'changes', 'r1'], as('sess-b')).code, 2, 'changes needs notes');
  const no = dibs(w, 'api', ['review', 'changes', 'r1', 'retry forever never gives up: cap it at 5'], as('sess-b'));
  assert.equal(no.code, 0, no.err);
  assert.match(told(w, 'sess-a'), /Message from api \(another agent, not the person\): api asked for changes in r1 \(feature at [0-9a-f]{7}\): retry forever never gives up: cap it at 5\n  Make them, commit, and ask again: dibs review request main\.\.feature/);
  assert.equal(dibs(w, 'web-app', ['review', 'check', 'feature'], { ...as('sess-a'), cwd: d }).code, 1);
});

it('where .dibs.json asks for reviews, the hook turns away a merge into main nobody approved, with the command to ask; an approval of that commit lets it through', t => {
  const w = setup(t);
  const d = repo(t, { reviewBeforeMerge: true });
  const plain = repo(t);
  const elsewhere = tmp(t, 'cwd');

  assert.equal(hook(w, bash('s1', plain, 'git merge feature')), null, 'a project that asks for nothing merges as before');
  const why = denied(hook(w, bash('s1', d, 'git merge --no-ff feature -m "ship it"')));
  assert.match(why, /^dibs: merges into main here need another agent's approving review first \(\.dibs\.json "reviewBeforeMerge"\), and feature at [0-9a-f]{7} has none\. Ask for one:\n  dibs review request feature -m "what to look at"\n/);
  assert.match(denied(hook(w, bash('s1', elsewhere, `cd ${d} && git status && git merge feature`))), /dibs review request feature( --repo \S+)? -m/, 'it follows cd');
  assert.match(denied(hook(w, bash('s1', elsewhere, `git -C ${d} merge feature`))), new RegExp(`dibs review request feature --repo ${d} -m`));
  assert.equal(hook(w, bash('s1', d, 'git merge --abort')), null, 'nothing new is merged');
  assert.match(denied(hook(w, bash('s1', d, 'git merge "$(git rev-parse feature)"'))) || '', /names what it merges with a \$variable/);
  // Into a branch that isn't main: no review needed.
  run(d, 'checkout', '-q', 'feature');
  assert.equal(hook(w, bash('s1', d, 'git merge main')), null);
  run(d, 'checkout', '-q', 'main');

  assert.equal(dibs(w, 'web-app', ['review', 'request', 'feature'], { ...as('sess-a'), cwd: d }).code, 0);
  assert.match(denied(hook(w, bash('s1', d, 'git merge feature'))), /feature at [0-9a-f]{7} is waiting for one: r1, asked of any agent/);
  assert.equal(dibs(w, 'person', ['review', 'approve', 'r1', 'read it'], owner).code, 0);
  assert.equal(hook(w, bash('s1', d, 'git merge feature')), null, 'approved: the merge goes ahead');
  assert.equal(hook(w, bash('s1', d, `git merge ${sha(d, 'feature')}`)), null, 'by its sha too');

  // A commit after the approval isn't covered by it.
  run(d, 'checkout', '-q', 'feature');
  fs.writeFileSync(path.join(d, 'more.js'), 'x\n');
  run(d, 'add', '-A');
  run(d, 'commit', '-qm', 'more');
  run(d, 'checkout', '-q', 'main');
  assert.match(denied(hook(w, bash('s1', d, 'git merge feature'))), /has none\. r1 approved it at [0-9a-f]{7}, and it has moved since\. Ask again for what it is now:\n  dibs review request feature -m/);

  // gh pr merge: the pull request's base is GitHub's to know, so it's taken to be main.
  assert.match(denied(hook(w, bash('s1', d, 'gh pr merge 7 --squash'))), /pull request #7 has none\. Ask for one:\n  dibs review request <its branch> --pr 7 -m/);
  assert.equal(dibs(w, 'web-app', ['review', 'request', 'feature', '--pr', '7'], { ...as('sess-a'), cwd: d }).code, 0);
  assert.equal(dibs(w, 'person', ['review', 'approve', 'r2'], owner).code, 0);
  assert.equal(hook(w, bash('s1', d, 'gh pr merge 7 --squash')), null);

  assert.equal(fs.existsSync(path.join(w.home, 'guard.log')), false, 'nothing went wrong inside the hook');
});

test('the phone and the page read reviews at /api/reviews and in the recap, without paths or sessions', async () => {
  const t0 = Date.now();
  const r = { id: 1, repo: '/Users/x/app/.git', root: '/Users/x/app', branch: 'fix-login', base: 'a'.repeat(40), head: 'b'.repeat(40), ref: 'fix-login', files: ['src/a.js'], changed: 1,
    from: { name: 'web-app', session: 'sess-a', agentId: 'main' }, reviewer: { name: 'ios', session: 'sess-c', agentId: 'main' }, state: 'approved', at: t0 - 6e4,
    answeredAt: t0 - 3e4, verdictBy: 'ios', verdictNote: 'bounded', history: [] };
  fs.writeFileSync(path.join(HOME, 'reviews.json'), JSON.stringify({ seq: 1, reviews: [r] }));
  const res = await web.api({ method: 'GET', path: '/api/reviews' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.reviews.map(x => [x.id, x.state, x.project, x.from, x.reviewer, x.by, x.verdict]), [['r1', 'approved', 'app', 'web-app', 'ios', 'ios', 'bounded']]);
  assert.doesNotMatch(JSON.stringify(res.json), /sess-|\/Users\//);
  const remote = await web.api({ method: 'GET', path: '/api/reviews', session: { kind: 'remote', act: false, device: 'abcdef12' } });
  assert.equal(remote.status, 200, 'a paired phone that can only look reads it too');
  assert.deepEqual(recapNow(t0 - 36e5).reviewed.map(x => [x.id, x.who, x.author, x.verdict]), [['r1', 'ios', 'web-app', 'approved']]);
});

it('a push that puts an unapproved commit on main is turned away; one the remote has, or a merge of an approved branch, goes through', t => {
  const w = setup(t);
  const d = repo(t, { reviewBeforeMerge: true });
  const bare = realPath(tmp(t, 'origin'));
  run(bare, 'init', '-q', '--bare');
  run(d, 'remote', 'add', 'origin', bare);
  run(d, 'push', '-q', 'origin', 'main');
  run(d, 'fetch', '-q', 'origin');
  const push = command => denied(hook(w, bash('s1', d, command)));

  assert.equal(push('git push'), null, 'nothing the remote lacks');
  fs.writeFileSync(path.join(d, 'hotfix.js'), 'x\n');
  run(d, 'add', '-A');
  run(d, 'commit', '-qm', 'hotfix on main');
  assert.match(push('git push'), /^dibs: pushes to main here need another agent's approving review first \(\.dibs\.json "reviewBeforeMerge"\), and main at [0-9a-f]{7} has none\. Ask for one:\n  dibs review request origin\/main\.\.main -m "what to look at"\n.*Push once it approves\./s);
  assert.match(push('git push origin HEAD:main'), /pushes to main/);
  assert.match(push('git push --force origin +HEAD:refs/heads/main'), /pushes to main/);
  assert.match(push('git push --all origin'), /pushes to main/);
  assert.match(push('git push origin feature:main'), /and main at [0-9a-f]{7} has none\. Ask for one:\n  dibs review request feature -m/);
  assert.equal(push('git push origin feature'), null, 'a branch that needs no review');
  assert.equal(push('git push --dry-run'), null);
  assert.equal(push('git push origin --delete old-branch'), null);
  run(d, 'reset', '-q', '--hard', 'origin/main');

  assert.equal(dibs(w, 'web-app', ['review', 'request', 'feature'], { ...as('sess-a'), cwd: d }).code, 0);
  assert.equal(dibs(w, 'person', ['review', 'approve', 'r1'], owner).code, 0);
  assert.equal(push('git push origin feature:main'), null, 'the approved commit itself');
  run(d, 'merge', '-q', '--no-ff', '-m', 'merge feature', 'feature');
  assert.equal(push('git push'), null, 'a merge commit whose merged-in side was approved');
  assert.equal(push('git push origin main'), null);
  assert.equal(fs.existsSync(path.join(w.home, 'guard.log')), false);
});

it('DIBS_GUARD=off in front of a merge or push skips the review check, as it does the guard; the words in a message do not', t => {
  const w = setup(t);
  const d = repo(t, { reviewBeforeMerge: true });
  const elsewhere = tmp(t, 'cwd');
  const check = command => denied(hook(w, bash('s1', d, command)));
  assert.equal(check('DIBS_GUARD=off git merge feature'), null);
  assert.equal(check('env DIBS_GUARD=off git push origin feature:main'), null);
  assert.equal(check(`export DIBS_GUARD=off; cd ${d} && git merge feature`), null);
  assert.equal(denied(hook(w, bash('s1', elsewhere, `cd ${d} && DIBS_GUARD=off git -C ${d} merge feature`))), null);
  assert.match(check('git commit --allow-empty -m "DIBS_GUARD=off" && git merge feature'), /feature at [0-9a-f]{7} has none/);
  assert.match(check('git merge feature'), /has none/);
});
