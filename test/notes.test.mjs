// dibs init: dibs.md beside the install, and a marked note pointing at it in
// the agents' instruction files. Every test runs the real CLI with HOME, DIBS_HOME
// and the working folder all in temp folders, never this machine's own files.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { tmp, sync, gitProject, BIN, posixOnly } from './helpers.mjs';

const ROOT = path.join(path.dirname(BIN), '..');
const MD = path.join(ROOT, 'dibs.md');
const read = f => fs.readFileSync(f, 'utf8');
const blocks = s => (s.match(/<!-- dibs:start -->/g) || []).length;
// The home dibs sees: os.homedir() reads USERPROFILE on Windows, HOME elsewhere.
const homeEnv = home => ({ HOME: home, USERPROFILE: home });

// A home with Claude Code (and, if asked, Codex) set up, and a repo to run in.
function place(t, { codex = false, claude = '# my rules\nbe terse\n' } = {}) {
  const home = tmp(t, 'home');
  fs.mkdirSync(path.join(home, '.claude'));
  if (claude != null) fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), claude);
  if (codex) fs.mkdirSync(path.join(home, '.codex'));
  // git names the repo by its real path (/private/var/... on macOS, the long name on Windows), and so does dibs.
  const repo = fs.realpathSync.native(gitProject(t, { 'CLAUDE.md': '# repo rules\n' }));
  // dibs.md goes beside the checkout these tests run from; each test takes it back out.
  // One left by a dibs run from this checkout would have nothing to write.
  fs.rmSync(MD, { force: true });
  t.after(() => fs.rmSync(MD, { force: true }));
  const init = (args = [], env = {}) => sync(home, ['init', ...args], { cwd: repo, env: { ...homeEnv(home), ...env } });
  return { home, repo, init, claude: path.join(home, '.claude', 'CLAUDE.md'), codex: path.join(home, '.codex', 'AGENTS.md') };
}

test('dibs init writes dibs.md from the skill and adds one note to CLAUDE.md, Codex\'s AGENTS.md and the repo\'s own files', t => {
  const p = place(t, { codex: true });
  const r = p.init();
  assert.equal(r.code, 0, r.err);
  for (const f of [MD, p.claude, p.codex, path.join(p.repo, 'CLAUDE.md')]) assert.match(r.out, new RegExp(`wrote ${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(read(MD), /^# dibs: instructions for coding agents/);
  assert.match(read(MD), /## When you need it/, 'the skill\'s own text');
  assert.doesNotMatch(read(MD), /^name: dibs/m, 'without its front matter');
  assert.ok(read(p.claude).startsWith('# my rules\nbe terse\n\n<!-- dibs:start -->\n## dibs\n'));
  assert.match(read(p.claude), new RegExp(`Read ${MD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} before running builds`));
  assert.match(read(p.claude), /Docs: https:\/\/dibs\.cc\n<!-- dibs:end -->\n$/);
  assert.equal(blocks(read(p.codex)), 1, 'made when ~/.codex exists');
  assert.equal(fs.existsSync(path.join(p.repo, 'AGENTS.md')), false, 'a repo file is never made without --repo');

  const before = [p.claude, p.codex, path.join(p.repo, 'CLAUDE.md'), MD].map(read);
  const again = p.init();
  assert.match(again.out, /Nothing to change/);
  assert.deepEqual([p.claude, p.codex, path.join(p.repo, 'CLAUDE.md'), MD].map(read), before, 'a second run changes nothing');
});

test('dibs init: no ~/.codex, no Codex file; --repo makes the repo\'s CLAUDE.md when it has none', t => {
  const p = place(t);
  fs.rmSync(path.join(p.repo, 'CLAUDE.md'));
  assert.equal(p.init().code, 0);
  assert.equal(fs.existsSync(path.join(p.home, '.codex')), false);
  assert.equal(fs.existsSync(path.join(p.repo, 'CLAUDE.md')), false);
  assert.equal(p.init(['--repo']).code, 0);
  assert.equal(blocks(read(path.join(p.repo, 'CLAUDE.md'))), 1);
});

test('dibs init also writes the note for Gemini CLI and OpenCode where they are set up, and --remove takes it out', t => {
  const p = place(t);
  const gemini = path.join(p.home, '.gemini', 'GEMINI.md');
  const opencode = path.join(p.home, '.config', 'opencode', 'AGENTS.md');
  assert.equal(p.init().code, 0);
  assert.ok(!fs.existsSync(gemini) && !fs.existsSync(opencode), 'not for tools that aren\'t there');
  fs.mkdirSync(path.dirname(gemini));
  fs.writeFileSync(gemini, '# gemini rules\n');
  fs.mkdirSync(path.dirname(opencode), { recursive: true });
  const r = p.init();
  assert.equal(r.code, 0, r.err);
  assert.ok(read(gemini).startsWith('# gemini rules\n\n<!-- dibs:start -->\n'));
  assert.equal(blocks(read(opencode)), 1, 'made when ~/.config/opencode exists');
  assert.equal(p.init(['--remove']).code, 0);
  assert.equal(read(gemini), '# gemini rules\n');
  assert.equal(blocks(read(opencode)), 0);
});

test('an upgrade replaces the old note where it is, never adds a second, and leaves every other line alone', t => {
  const old = '# my rules\n\n<!-- dibs:start -->\n## dibs\nRead /old/place/dibs.md first.\n<!-- dibs:end -->\n\n## after\nmore of mine\n';
  const p = place(t, { claude: old });
  assert.equal(p.init().code, 0);
  const now = read(p.claude);
  assert.equal(blocks(now), 1);
  assert.doesNotMatch(now, /\/old\/place/);
  assert.ok(now.startsWith('# my rules\n\n<!-- dibs:start -->\n'));
  assert.ok(now.endsWith('<!-- dibs:end -->\n\n## after\nmore of mine\n'), now);
});

test('what others wrote inside the note is kept, right below it, by an upgrade and by --remove', t => {
  const mine = '## boat\nOne VM at most.\n\n- never respawn\n\n## Stripe\nTest mode only.';
  const p = place(t, { claude: `# my rules\n\n<!-- dibs:start -->\n## dibs\nRead /old/place/dibs.md first.\n${mine}\n<!-- dibs:end -->\n\n## after\nmore\n` });
  for (let i = 0; i < 2; i++) {
    assert.equal(p.init().code, 0);
    const now = read(p.claude);
    assert.ok(now.includes(`<!-- dibs:end -->\n\n${mine}\n\n## after\nmore\n`), now);
    assert.equal(now.split('## boat').length, 2, 'once');
    assert.doesNotMatch(now, /old\/place/);
  }
  assert.equal(p.init(['--remove']).code, 0);
  assert.ok(read(p.claude).includes(mine));
});

test('a note whose markers somebody took out is marked again where it is, not added a second time', t => {
  const p = place(t, { claude: '# my rules\n\n## dibs\nThis machine runs dibs, the CLI that coding agents use. Read /old/place/dibs.md before running builds. Docs: https://dibs.cc\n## Copy\nshort\n' });
  for (let i = 0; i < 2; i++) {
    assert.equal(p.init().code, 0);
    assert.match(read(p.claude), /^# my rules\n\n<!-- dibs:start -->\n## dibs\nThis machine runs dibs, [^\n]*\n<!-- dibs:end -->\n## Copy\nshort\n$/);
    assert.doesNotMatch(read(p.claude), /old\/place/);
  }
  const own = place(t, { claude: '## dibs\nAsk me before using dibs.\n' });
  assert.equal(own.init().code, 0);
  assert.ok(read(own.claude).startsWith('## dibs\nAsk me before using dibs.\n\n<!-- dibs:start -->'), "the person's own section about dibs stays theirs");
});

test('a CRLF file keeps its line endings, inside the note too', t => {
  const p = place(t, { claude: '# mine\r\nkeep this\r\n' });
  assert.equal(p.init().code, 0);
  const s = read(p.claude);
  assert.ok(s.startsWith('# mine\r\nkeep this\r\n\r\n<!-- dibs:start -->\r\n## dibs\r\n'));
  assert.doesNotMatch(s.replace(/\r\n/g, ''), /\n/, 'no bare LF anywhere');
  assert.equal(p.init(['--remove']).code, 0);
  assert.equal(read(p.claude), '# mine\r\nkeep this\r\n');
});

test('DIBS_NO_AGENT_NOTES=1 writes nothing', t => {
  const p = place(t, { codex: true });
  const r = p.init([], { DIBS_NO_AGENT_NOTES: '1' });
  assert.equal(r.code, 0);
  assert.match(r.out, /DIBS_NO_AGENT_NOTES is set/);
  assert.equal(read(p.claude), '# my rules\nbe terse\n');
  assert.equal(fs.existsSync(p.codex), false);
  assert.equal(fs.existsSync(MD), false);
});

test('dibs init --remove takes out dibs.md and every note, and puts each file back as it was', t => {
  const p = place(t, { codex: true });
  assert.equal(p.init().code, 0);
  const r = p.init(['--remove']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /cleaned .*dibs\.md/);
  assert.equal(read(p.claude), '# my rules\nbe terse\n');
  assert.equal(read(path.join(p.repo, 'CLAUDE.md')), '# repo rules\n');
  assert.equal(blocks(read(p.codex)), 0);
  assert.equal(fs.existsSync(MD), false);
});

test('writes keep the file\'s mode and its symlink, leave no temp file, and a write that fails leaves the file whole', { skip: posixOnly('Windows has no file modes: a read-only folder still takes a new file') }, t => {
  const p = place(t);
  const real = path.join(tmp(t, 'dotfiles'), 'CLAUDE.md');
  fs.writeFileSync(real, '# shared from my dotfiles\n', { mode: 0o600 });
  fs.chmodSync(real, 0o600);
  fs.rmSync(p.claude);
  fs.symlinkSync(real, p.claude);
  assert.equal(p.init().code, 0);
  assert.ok(fs.lstatSync(p.claude).isSymbolicLink(), 'still a link');
  assert.equal(blocks(read(real)), 1);
  assert.equal(fs.statSync(real).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(real)), ['CLAUDE.md'], 'no temp file left beside it');

  // A folder it can't write in: the temp file can't be made, so the file keeps every byte.
  fs.writeFileSync(real, '# shared from my dotfiles\n');
  fs.chmodSync(path.dirname(real), 0o555);
  let r;
  try { r = p.init(); } finally { fs.chmodSync(path.dirname(real), 0o755); }
  assert.notEqual(r.code, 0);
  assert.equal(read(real), '# shared from my dotfiles\n');
});

test('an npm install writes dibs.md and the notes on its first command after an install or upgrade, once', t => {
  const home = tmp(t, 'home');
  fs.mkdirSync(path.join(home, '.claude'));
  const pkg = path.join(tmp(t, 'npm'), 'lib', 'node_modules', '@dibssoftware', 'dibs');
  // test/fake-simctl.mjs too: the test environment points dibs at it.
  for (const f of ['bin', 'src', 'skills', 'README.md', 'CHANGELOG.md', 'test/fake-simctl.mjs']) fs.cpSync(path.join(ROOT, f), path.join(pkg, f), { recursive: true });
  const cwd = tmp(t, 'somewhere');
  const run = () => sync(home, ['mine'], { cwd, env: homeEnv(home), bin: path.join(pkg, 'bin', 'dibs.mjs') });
  const first = run();
  assert.match(first.err, /wrote .*node_modules[\\/]@dibssoftware[\\/]dibs[\\/]dibs\.md/);
  assert.match(read(path.join(home, '.claude', 'CLAUDE.md')), /node_modules[\\/]@dibssoftware[\\/]dibs[\\/]dibs\.md before running builds/);
  assert.doesNotMatch(run().err, /wrote/, 'the next command writes nothing');
  // The checkout these tests run from isn't an npm install: it never writes on its own.
  assert.doesNotMatch(sync(tmp(t, 'home2'), ['mine'], { cwd, env: homeEnv(home) }).err, /wrote/);
});

// ~/.claude/CLAUDE.md told every agent to read ~/dibs/dibs.md, and it wasn't there: dibs.md is
// gitignored, and a checkout updated by git merges never ran install.sh or dibs init (2026-11-28).
test('any dibs command puts back a missing dibs.md, and rewrites it after an update or a git merge in the checkout', t => {
  const home = tmp(t, 'home');
  fs.mkdirSync(path.join(home, '.claude'));
  const claude = path.join(home, '.claude', 'CLAUDE.md');
  fs.writeFileSync(claude, '# mine\n');
  const co = tmp(t, 'checkout');
  // test/fake-simctl.mjs too: the test environment points dibs at it.
  for (const f of ['bin', 'src', 'skills', 'docs', 'README.md', 'CHANGELOG.md', 'package.json', 'test/fake-simctl.mjs']) fs.cpSync(path.join(ROOT, f), path.join(co, f), { recursive: true });
  fs.writeFileSync(path.join(co, '.gitignore'), 'dibs.md\n');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: co, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'dibs');
  const md = path.join(co, 'dibs.md');
  const cwd = tmp(t, 'somewhere');
  const run = () => sync(home, ['mine'], { cwd, env: { ...homeEnv(home), DIBS_KEEP_MD: '1' }, bin: path.join(co, 'bin', 'dibs.mjs') });

  assert.equal(fs.existsSync(md), false);
  run();
  assert.match(read(md), /^# dibs: instructions for coding agents\n/);
  assert.match(read(md), /## When you need it/);
  assert.equal(read(claude), '# mine\n', 'only dibs.md: the notes in the agents\' files are dibs init\'s');
  const at = fs.statSync(md).mtimeMs;
  run();
  assert.equal(fs.statSync(md).mtimeMs, at, 'a current dibs.md is left alone');

  // An update: the version on disk moves on, and the next command writes it.
  const vf = path.join(co, 'src', 'version.mjs');
  fs.writeFileSync(vf, read(vf).replace(/VERSION = '[^']+'/, "VERSION = '9.9.9'"));
  run();
  assert.match(read(md), /Written by dibs 9\.9\.9/);

  // A merge that changes the skill.
  git('checkout', '-qb', 'docs');
  fs.appendFileSync(path.join(co, 'skills', 'dibs', 'SKILL.md'), '\nA line from the merged branch.\n');
  git('commit', '-qam', 'skill');
  git('checkout', '-q', 'main');
  assert.doesNotMatch(read(md), /merged branch/);
  git('merge', '-q', 'docs');
  run();
  assert.match(read(md), /A line from the merged branch\./);

  // Gone (a fresh clone, a cleanup): back on the next command.
  fs.rmSync(md);
  run();
  assert.ok(fs.existsSync(md));
});

test('dibs init in dibs\'s own source leaves its tracked AGENTS.md and CLAUDE.md alone', t => {
  const home = tmp(t, 'home');
  fs.mkdirSync(path.join(home, '.claude'));
  const files = { 'AGENTS.md': '# Working on dibs\n', 'CLAUDE.md': '@AGENTS.md\n', 'package.json': JSON.stringify({ name: '@dibssoftware/dibs', version: '0.0.1' }) };
  const repo = fs.realpathSync.native(gitProject(t, files));
  t.after(() => fs.rmSync(MD, { force: true }));
  for (const args of [[], ['--repo']]) {
    const r = sync(home, ['init', ...args], { cwd: repo, env: homeEnv(home) });
    assert.equal(r.code, 0, r.err);
    assert.equal(read(path.join(repo, 'AGENTS.md')), files['AGENTS.md']);
    assert.equal(read(path.join(repo, 'CLAUDE.md')), files['CLAUDE.md']);
  }
  assert.equal(blocks(read(path.join(home, '.claude', 'CLAUDE.md'))), 1, 'the agents\' own files still get the note');
});
