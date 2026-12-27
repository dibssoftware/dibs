// install.sh against a release host on 127.0.0.1: the tarball's sum is always
// checked, a wrong one installs nothing, and a script cut off mid-download runs
// nothing. Release tarballs are built the way release.sh builds them.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp, posixFile } from './helpers.mjs';

const test = posixFile(nodeTest, 'install.sh is for macOS, Linux and WSL; native Windows installs with install.ps1 (test/installps.test.mjs)');
import { VERSION } from '../src/version.mjs';
import { unpatched } from '../src/nodecheck.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TAG = `v${VERSION}`;

// A release tarball of this checkout: the folders install.sh copies, under one top folder.
function tarball(dir) {
  const top = path.join(dir, 'stage', `dibs-${TAG}`);
  fs.mkdirSync(top, { recursive: true });
  for (const f of ['bin', 'src', 'skills', 'LICENSE', 'README.md', 'CHANGELOG.md']) fs.cpSync(path.join(ROOT, f), path.join(top, f), { recursive: true });
  const file = path.join(dir, 'www', `dibs-${TAG}.tar.gz`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync('tar', ['-czf', file, '-C', path.join(dir, 'stage'), `dibs-${TAG}`]);
  const sum = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  fs.writeFileSync(`${file}.sha256`, `${sum}  dibs-${TAG}.tar.gz\n`);
  return { file, sum };
}

async function host(t, dir) {
  const server = http.createServer((req, res) => {
    const f = path.join(dir, 'www', path.basename(new URL(req.url, 'http://x').pathname));
    if (!fs.existsSync(f)) { res.writeHead(404).end(); return; }
    res.writeHead(200).end(fs.readFileSync(f));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

// DIBS_NO_ON: dibs on would put this checkout's copy in the login items of whoever runs the suite.
const install = (dir, env, script = path.join(ROOT, 'install.sh'), args = []) => new Promise(resolve => {
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  // Run from the temp folder: install.sh notes the repo it runs in, and this checkout's files aren't the test's to change.
  execFile('sh', [script, ...args], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: home, DIBS_PREFIX: path.join(home, '.dibs-cli'), DIBS_BIN_DIR: path.join(home, 'bin'), DIBS_VERSION: TAG, DIBS_NO_ON: '1', DIBS_VERBOSE: '1', ...env },
  }, (err, out, errOut) => resolve({ code: err ? err.code : 0, out: out + errOut, home }));
});

test('install.sh from a release host checks the .sha256 beside the tarball and installs', async t => {
  const dir = tmp(t, 'install');
  const { sum } = tarball(dir);
  const r = await install(dir, { DIBS_BASE: await host(t, dir) });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`checksum ok: ${sum}`));
  assert.ok(fs.existsSync(path.join(r.home, '.dibs-cli', 'bin', 'dibs.mjs')));
  assert.equal(fs.readlinkSync(path.join(r.home, 'bin', 'dibs')), path.join(r.home, '.dibs-cli', 'bin', 'dibs.mjs'));
});

test('install.sh says next to nothing, and puts dibs on the PATH once, in the file their shell reads', async t => {
  const dir = tmp(t, 'install'), base = await (tarball(dir), host(t, dir)), home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, '.zshrc'), 'alias g=git\n');
  const env = { DIBS_BASE: base, DIBS_VERBOSE: '', SHELL: '/bin/zsh' };
  let r = await install(dir, env);
  assert.equal(r.out, `The dibs command works in terminals you open from now on.\n\ndibs ${VERSION} is installed. Turn it on: dibs on\n`);
  const rc = 'alias g=git\n\n# dibs\nexport PATH="$HOME/bin:$PATH"\n';
  assert.equal(fs.readFileSync(path.join(home, '.zshrc'), 'utf8'), rc);
  assert.match(execFileSync('sh', ['-c', '. "$HOME/.zshrc"; command -v dibs'], { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8' }), /home\/bin\/dibs$/m);
  r = await install(dir, env);
  assert.equal(fs.readFileSync(path.join(home, '.zshrc'), 'utf8'), rc, 'an update leaves it alone');
  assert.doesNotMatch(r.out, /PATH/);

  // A shell it doesn't know, or one asked to be left alone: the line to add.
  for (const o of [{ SHELL: '/bin/tcsh' }, { DIBS_NO_PATH: '1' }]) {
    const d = tmp(t, 'install');
    tarball(d);
    const x = await install(d, { ...env, DIBS_BASE: await host(t, d), ...o });
    assert.match(x.out, /To use the dibs command, add this to your shell's settings:\n {2}export PATH="\$HOME\/bin:\$PATH"/);
    assert.deepEqual(fs.readdirSync(x.home).filter(f => /rc$|profile$/.test(f)), []);
  }
});

test('install.sh in a job another computer sent installs the release, not from the project the job came from', async t => {
  const dir = tmp(t, 'install');
  tarball(dir);
  const r = await install(dir, { DIBS_BASE: await host(t, dir), DIBS_REMOTE_JOB: 'x-1', DIBS_REPO: '/gone/project' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /checksum ok/);
});

test('install.sh: a tarball that doesn\'t match its sum installs nothing', async t => {
  const dir = tmp(t, 'install');
  const { file } = tarball(dir);
  fs.appendFileSync(file, 'tampered');
  const r = await install(dir, { DIBS_BASE: await host(t, dir) });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /checksum mismatch/);
  assert.equal(fs.existsSync(path.join(r.home, '.dibs-cli')), false);
  assert.equal(fs.existsSync(path.join(r.home, 'bin', 'dibs')), false);
});

test('install.sh: no sum to check against installs nothing', async t => {
  const dir = tmp(t, 'install');
  const { file } = tarball(dir);
  fs.rmSync(`${file}.sha256`);
  const r = await install(dir, { DIBS_BASE: await host(t, dir) });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /couldn't get the checksum/);
  assert.equal(fs.existsSync(path.join(r.home, '.dibs-cli')), false);
});

test('install.sh turns away exactly the Node versions dibs turns away', async t => {
  const dir = tmp(t, 'install');
  // A node that says it's another version, ahead of the real one on PATH.
  const fake = path.join(dir, 'fake');
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, 'as.cjs'), "Object.defineProperty(process, 'versions', { value: { ...process.versions, node: process.env.AS_NODE } });");
  fs.writeFileSync(path.join(fake, 'node'), `#!/bin/sh\nexec "${process.execPath}" -r "${path.join(fake, 'as.cjs')}" "$@"\n`, { mode: 0o755 });
  for (const v of ['22.23.4', '22.24.0', '24.22.1', '24.24.0', '25.9.0', '26.12.1', '26.15.0', '26.15.1', '27.0.0']) {
    const r = await install(dir, { PATH: `${fake}:${process.env.PATH}`, AS_NODE: v, DIBS_BASE: 'http://127.0.0.1:9' });
    assert.equal(r.code, 1, r.out);
    assert.equal(/known security holes/.test(r.out), unpatched(v) !== null, `${v}: ${r.out}`);
  }
});

test('install.sh cut off mid-download, as curl | sh would run it, does nothing', async t => {
  const dir = tmp(t, 'install');
  const text = fs.readFileSync(path.join(ROOT, 'install.sh'), 'utf8');
  const half = path.join(dir, 'half.sh');
  fs.writeFileSync(half, text.slice(0, Math.floor(text.length * 0.6)));
  const r = await install(dir, { DIBS_BASE: 'http://127.0.0.1:9' }, half);
  assert.equal(fs.existsSync(path.join(r.home, '.dibs-cli')), false);
  assert.doesNotMatch(r.out, /downloading/);
});

test('install.sh writes dibs.md into the install folder and a note pointing at it into ~/.claude/CLAUDE.md, and again on every run', async t => {
  const dir = tmp(t, 'install');
  tarball(dir);
  fs.mkdirSync(path.join(dir, 'home', '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'home', '.claude', 'CLAUDE.md'), '# mine\n');
  const base = await host(t, dir);
  const r = await install(dir, { DIBS_BASE: base });
  assert.equal(r.code, 0, r.out);
  const md = path.join(r.home, '.dibs-cli', 'dibs.md');
  assert.match(fs.readFileSync(md, 'utf8'), /^# dibs: instructions for coding agents/);
  const claude = fs.readFileSync(path.join(r.home, '.claude', 'CLAUDE.md'), 'utf8');
  assert.ok(claude.startsWith('# mine\n\n<!-- dibs:start -->'));
  // Node runs dibs from its real path (/private/var/... on macOS), and names dibs.md by it.
  assert.ok(claude.includes(`Read ${fs.realpathSync(md)} before running builds`), claude);
  assert.match(r.out, /wrote .*dibs\.md/);
  // Run again (an upgrade swaps the folder in whole): dibs.md is back, the note is still one.
  fs.rmSync(md);
  const again = await install(dir, { DIBS_BASE: base });
  assert.equal(again.code, 0, again.out);
  assert.ok(fs.existsSync(md));
  assert.equal(fs.readFileSync(path.join(r.home, '.claude', 'CLAUDE.md'), 'utf8').split('<!-- dibs:start -->').length, 2);
});

test('install.sh with DIBS_NO_AGENT_NOTES=1 writes no dibs.md and no note', async t => {
  const dir = tmp(t, 'install');
  tarball(dir);
  fs.mkdirSync(path.join(dir, 'home', '.claude'), { recursive: true });
  const r = await install(dir, { DIBS_BASE: await host(t, dir), DIBS_NO_AGENT_NOTES: '1' });
  assert.equal(r.code, 0, r.out);
  assert.equal(fs.existsSync(path.join(r.home, '.dibs-cli', 'dibs.md')), false);
  assert.equal(fs.existsSync(path.join(r.home, '.claude', 'CLAUDE.md')), false);
});

test('install.sh turns dibs on, leaves it off for someone who turned it off, and passes a code on to dibs connect', { skip: process.platform !== 'darwin' && 'login items are launchd\'s here' }, async t => {
  const dir = tmp(t, 'install'), items = path.join(dir, 'items'), ctl = path.join(dir, 'launchctl');
  // Nothing here reaches the real login items: a stand-in launchctl, and a folder of its own for the plists.
  fs.mkdirSync(items);
  fs.writeFileSync(ctl, '#!/bin/sh\n[ "$1" = print ] && exit 113\nexit 0\n', { mode: 0o755 });
  const env = { DIBS_SOURCE: ROOT, DIBS_NO_ON: '', DIBS_LAUNCHCTL: ctl, DIBS_LAUNCH_AGENTS: items, DIBS_ALLOW_UNPATCHED: '1', DIBS_NO_AGENT_NOTES: '1', DIBS_RELAY_URL: 'ws://127.0.0.1:9', DIBS_LINK_WAIT: '300' };
  const parts = () => fs.readdirSync(items).sort();
  let r = await install(dir, env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /dibs is on, and starts by itself when you log in\./);
  assert.match(r.out, /See your agents +dibs open/, 'no browser opens from a script');
  assert.deepEqual(parts(), ['dev.dibs.guard.plist', 'dev.dibs.web.plist']);
  assert.match(fs.readFileSync(path.join(r.home, '.claude', 'settings.json'), 'utf8'), /dibs-guard/);

  fs.writeFileSync(path.join(r.home, '.dibs', 'was-on.json'), '["web"]');
  for (const f of parts()) fs.rmSync(path.join(items, f));
  r = await install(dir, env);
  assert.match(r.out, /dibs is still off here\. Turn it on: dibs on/);
  assert.deepEqual(parts(), []);

  fs.rmSync(path.join(r.home, '.dibs', 'was-on.json'));
  r = await install(dir, env, undefined, ['7KQM-2XRP-9DHT']);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /dibs is on[^]*The part of dibs that keeps computers connected isn't answering/);
});
