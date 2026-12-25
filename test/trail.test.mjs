// The trail (src/trail.mjs, src/trailnote.mjs): what agents got done, kept by dibs itself. The
// guard hook notes a commit, merge, tag, push, release or upload before it runs; dibs shows it only
// once git or the agent's transcript says it happened. Test suites and deploys come from dibs run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, HOOK, posixOnly } from './helpers.mjs';
import { milestone } from '../src/trailnote.mjs';
import { runItem, story, settle } from '../src/trail.mjs';
import { recapOf } from '../src/recap.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

// A Mac with one agent session (web-app, session s1), its transcript, and a repo on a branch.
function setup(t) {
  const home = tmp(t, 'trail');
  const sessions = path.join(home, 'sessions');
  fs.mkdirSync(sessions);
  fs.writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 's1', name: 'web-app' }));
  const repo = path.join(home, 'web-app');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'start');
  git(repo, 'checkout', '-q', '-b', 'fix-login');
  const tx = path.join(home, 's1.jsonl');
  fs.writeFileSync(tx, `${JSON.stringify({ type: 'user', message: { content: 'Fix the login page' } })}\n`);
  const env = { DIBS_SESSIONS: sessions };
  let n = 0;
  // The hook seeing a Bash call, as Claude Code sends it; returns its tool id.
  const hook = (command, cwd = repo) => {
    const tool = `toolu_${++n}`;
    const input = { hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'Bash', tool_use_id: tool, transcript_path: tx, cwd, permission_mode: 'default', tool_input: { command } };
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, DIBS_HOME: home, ...env } });
    assert.equal(r.status, 0, r.stderr);
    return { tool, out: r.stdout };
  };
  // The command's result landing in the transcript, as Claude Code writes it.
  const result = (tool, ok) => fs.appendFileSync(tx, `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString(),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: ok ? 'done' : 'Exit code 1', is_error: !ok }] } })}\n`);
  const trail = () => { const r = sync(home, ['trail', '--json'], { agent: 'viewer', env }); assert.equal(r.code, 0, r.err); return JSON.parse(r.out); };
  return { home, repo, env, hook, result, trail };
}

test('a commit an agent makes is on the trail with its subject, marked as dibs\'s record; one that never happened is not', { skip: posixOnly('the hook test runs git through sh') }, t => {
  const w = setup(t);
  const failed = w.hook('git commit -m "Half done"');
  w.result(failed.tool, false);
  const { tool } = w.hook('git add -A && git commit -m "Fix the login button on Safari"');
  git(w.repo, 'commit', '-q', '--allow-empty', '-m', 'Fix the login button on Safari');
  w.result(tool, true);
  const items = w.trail();
  assert.deepEqual(items.map(x => [x.who, x.kind, x.text, x.repo, x.auto]),
    [['web-app', 'commit', 'committed "Fix the login button on Safari" to fix-login', 'web-app', true]]);
  assert.equal(items[0].sha, git(w.repo, 'rev-parse', '--short=7', 'HEAD'));
});

test('a merge into main is shipped: on the trail, in the recap, and on the phone; a merge into a branch is not', { skip: posixOnly('the hook test runs git through sh') }, t => {
  const w = setup(t);
  git(w.repo, 'commit', '-q', '--allow-empty', '-m', 'Fix the login button');
  const into = w.hook('git merge main');
  git(w.repo, 'merge', '-q', 'main');
  w.result(into.tool, true);
  const merge = w.hook('git checkout main && git merge fix-login');
  git(w.repo, 'checkout', '-q', 'main');
  git(w.repo, 'merge', '-q', 'fix-login');
  w.result(merge.tool, true);
  const items = w.trail().filter(x => x.kind === 'merge');
  assert.deepEqual(items.map(x => [x.text, !!x.ships]), [['merged fix-login into main', true]],
    'merging main into the branch moved nothing (already up to date), and the merge that did names where it landed');
  const recap = JSON.parse(sync(w.home, ['recap', '--json', '--since', '1h'], { agent: 'viewer', env: { ...w.env, AI_AGENT: '1' } }).out);
  assert.deepEqual(recap.shipped.map(x => [x.who, x.text]), [['web-app', 'merged fix-login into main']]);
  assert.match(recap.trail[0].text, /merged fix-login into main/);
  const push = spawnSync(process.execPath, ['--input-type=module', '-e', "const { gather } = await import('./src/push.mjs'); console.log(JSON.stringify(gather({}, Date.now())))"],
    { cwd: path.join(import.meta.dirname, '..'), encoding: 'utf8', env: { ...process.env, DIBS_HOME: w.home, ...w.env } });
  assert.equal(push.status, 0, push.stderr);
  const shipped = JSON.parse(push.stdout).filter(x => x.kind === 'shipped');
  assert.deepEqual(shipped.map(x => [x.who, x.text, x.auto]), [['web-app', 'merged fix-login into main in web-app', true]]);
});

test('a push shows once the transcript says it worked; a tag shows if it was made, even when the push after it failed', { skip: posixOnly('the hook test runs git through sh') }, t => {
  const w = setup(t);
  const ok = w.hook('git push origin fix-login');
  w.result(ok.tool, true);
  const bad = w.hook('git push origin main');
  w.result(bad.tool, false);
  const pending = w.hook('git push');
  const tag = w.hook('git tag v1.4.0 && git push origin v1.4.0');
  git(w.repo, 'tag', 'v1.4.0');
  w.result(tag.tool, false);
  const old = w.hook('git tag v1.4.0');
  w.result(old.tool, false);
  assert.ok(pending.tool);
  assert.deepEqual(w.trail().map(x => [x.kind, x.text, !!x.ships]), [
    ['push', 'pushed fix-login to origin', false],
    ['tag', 'tagged v1.4.0', true],
  ], 'the failed push, the one still running and the tag that was already there are left out');
});

test('a result is found however much the agent did before it came, and wherever a read happens to end', t => {
  const f = path.join(tmp(t), 'long.jsonl'), at = Date.now() - 6e4;
  const line = JSON.stringify({ type: 'user', timestamp: new Date(at + 5000).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: 'pr1', is_error: false, content: 'ok' }] } });
  // Right after it, a megabyte on, and cut in half by where the first read stops.
  for (const before of [0, 1024 ** 2, 256 * 1024 - 60]) {
    fs.writeFileSync(f, `${before ? `${'x'.repeat(before - 1)}\n` : ''}${line}\n`);
    const r = settle({ kind: 'pr', at, sid: 's', tool: 'pr1', tx: f, txAt: 0, branch: 'login', who: 'web' });
    assert.equal(r.items[0]?.text, 'opened a pull request from login', String(before));
  }
});

test('a release, a pull request and an App Store Connect upload are on the trail by what the transcript says', { skip: posixOnly('the hook test runs git through sh') }, t => {
  const w = setup(t);
  const release = w.hook('gh release create v1.4.0 --notes "Login works on Safari"');
  w.result(release.tool, true);
  const upload = w.hook(`dibs run xcode-build -m 'upload' -- xcodebuild -exportArchive -archivePath /tmp/App.xcarchive -exportOptionsPlist /dev/stdin -exportPath /tmp/out <<'EOF'
<plist version="1.0"><dict><key>method</key><string>app-store-connect</string><key>destination</key><string>upload</string></dict></plist>
EOF`);
  w.result(upload.tool, false);
  const pr = w.hook('gh pr create --fill');
  w.result(pr.tool, true);
  assert.deepEqual(w.trail().map(x => [x.kind, x.text, x.ok, !!x.ships]), [
    ['release', 'published release v1.4.0 on GitHub', true, true],
    ['upload', 'tried to upload a build to App Store Connect, and it failed', false, false],
    ['pr', 'opened a pull request from fix-login', true, false],
  ]);
});

test('the trail shows on the agent\'s thread for the phone, test runs by name included', { skip: posixOnly('the hook test runs git through sh') }, t => {
  const w = setup(t);
  const as = { agent: 'web-app', env: { ...w.env, CLAUDE_CODE_SESSION_ID: 's1' } };
  assert.equal(sync(w.home, ['say', 'on the login page'], as).code, 0);
  assert.equal(sync(w.home, ['run', 'test', '-m', 'run the login suite', '--', 'node', '-e', 'process.exit(1)'], as).code, 1);
  assert.equal(sync(w.home, ['run', 'test', '-m', 'run the login suite', '--', 'node', '-e', '0'], as).code, 0);
  const { tool } = w.hook('git commit -am "Fix the login button"');
  git(w.repo, 'commit', '-q', '--allow-empty', '-m', 'Fix the login button');
  w.result(tool, true);
  const r = sync(w.home, ['threads', '--json'], { agent: 'viewer', env: w.env });
  assert.equal(r.code, 0, r.err);
  const th = JSON.parse(r.out).threads.find(x => x.to === 'web-app');
  assert.deepEqual(th.trail.map(x => x.text), ['tests passed: run the login suite (after 1 failed run)', 'committed "Fix the login button" to fix-login']);
  assert.ok(th.trail.every(x => x.auto));
});

test('the hook notes nothing for a command the guard turned away, and loads the trail only for what looks like a milestone', { skip: posixOnly('the hook test runs git through sh') }, t => {
  const w = setup(t);
  const denied = w.hook('xcodebuild -scheme App build && git commit -m "Build it"');
  assert.match(denied.out, /"permissionDecision":"deny"/);
  assert.ok(!fs.existsSync(path.join(w.home, 'trail.jsonl')));
  w.hook('git status && git log --oneline');
  assert.ok(!fs.existsSync(path.join(w.home, 'trail.jsonl')), 'reads are no milestone');
  w.hook('git commit -m "Fix: token=abc123 leaked"');
  const line = fs.readFileSync(path.join(w.home, 'trail.jsonl'), 'utf8');
  assert.doesNotMatch(line, /abc123/, 'the command itself is never written down');
});

test('what counts as a milestone, and what is only a look', () => {
  const m = (cmd, src = '') => milestone(cmd.split(' '), src, '/w')?.kind ?? null;
  assert.equal(m('git commit -m x'), 'commit');
  assert.equal(m('git -C /other commit -m x'), 'commit');
  assert.equal(milestone('git -C /other commit'.split(' '), '', '/w').dir, path.resolve('/w', '/other'));
  assert.equal(m('git commit --dry-run'), null);
  assert.equal(m('git tag -l'), null);
  assert.equal(m('git tag'), null);
  assert.equal(m('git tag -d v1'), null);
  assert.equal(m('git tag -a v1.0 -m release'), 'tag');
  assert.equal(milestone('git tag -a v1.0 -m release'.split(' '), '', '/w').name, 'v1.0');
  assert.equal(m('git push --delete origin x'), null);
  assert.equal(m('git merge --abort'), null);
  assert.equal(m('gh release create v2'), 'release');
  assert.equal(m('gh release list'), null);
  assert.equal(m('gh pr merge 12 --squash'), 'prmerge');
  assert.equal(m('asc builds upload --ipa App.ipa'), 'upload');
  assert.equal(m('asc builds list --app 1'), null);
  assert.equal(m('altool --upload-app -f App.ipa'), 'upload');
  assert.equal(m('xcodebuild -exportArchive -exportOptionsPlist /dev/stdin', '<key>destination</key><string>export</string>'), null);
  assert.equal(m('npm publish'), 'publish');
  assert.equal(m('npm publish --dry-run'), null);
  assert.equal(m('npm run build'), null);
});

test('a test run that failed and then passed is one line; builds and stopped runs are not news', () => {
  const end = (id, at, code, more = {}) => ({ kind: 'end', type: 'run', id, at, who: 'web-app', res: ['test'], code, key: 'k', purpose: 'login suite', ...more });
  const items = story([
    end(1, 1, 1), end(2, 2, 1), end(3, 3, 0),
    end(4, 4, 0, { res: ['xcode-build'] }), end(5, 5, 143), end(6, 6, 0, { res: ['deploy'], purpose: 'guard: wrangler deploy', key: 'd' }),
    end(7, 7, 1), { at: 8, who: 'web-app', kind: 'commit', ok: true, text: 'committed "Fix"' }, end(9, 9, 0),
  ].map(e => (e.kind === 'end' ? runItem(e) : e)).filter(Boolean));
  assert.deepEqual(items.map(x => x.text), [
    'tests passed: login suite (after 2 failed runs)',
    'deployed: wrangler deploy',
    'tests failed (exit 1): login suite',
    'committed "Fix"',
    'tests passed: login suite',
  ]);
});

test('the recap counts what dibs saw: shipped things on their own, and one line per agent', () => {
  const T = Date.UTC(2026, 10, 26, 18), H = 36e5;
  const trail = [
    { at: T - H, who: 'a1', kind: 'commit', ok: true, text: 'committed "One"', auto: true },
    { at: T - H + 1, who: 'a1', kind: 'commit', ok: true, text: 'committed "Two"', auto: true },
    { at: T - 30 * 6e4, who: 'a1', kind: 'merge', ok: true, ships: true, text: 'merged x into main', auto: true },
    { at: T - 5 * H, who: 'a2', kind: 'commit', ok: true, text: 'committed "Old"', auto: true },
  ];
  const r = recapOf({ since: T - 2 * H, t: T, posts: [], events: [], questions: [], threads: [], trail });
  assert.equal(r.empty, false);
  assert.deepEqual(r.shipped.map(x => x.text), ['merged x into main']);
  assert.deepEqual(r.trail.map(x => [x.who, x.text]), [['a1', 'merged x into main; 2 commits, the last "Two"']]);
});
