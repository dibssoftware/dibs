// Every place a release writes its version agrees with src/version.mjs. Three
// releases in a row (0.0.96 to 0.0.98) left the README install link or the
// Mac app's version behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp, bg, port, answers, until } from './helpers.mjs';
import { VERSION } from '../src/version.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const found = (re, text) => text.match(re)?.[1] ?? null;

test('the version is the same in every file a release bumps, and the CHANGELOG starts with it', () => {
  const places = {
    '.claude-plugin/plugin.json version': JSON.parse(read('.claude-plugin/plugin.json')).version,
    'package.json version': JSON.parse(read('package.json')).version,
    'install.sh DEFAULT_VERSION': found(/^DEFAULT_VERSION="v([\d.]+)"/m, read('install.sh')),
    'docs/install.md install link': found(/raw\.githubusercontent\.com\/[^/]+\/dibs\/v([\d.]+)\/install\.sh/, read('docs/install.md')),
    'app/project.yml MARKETING_VERSION': found(/MARKETING_VERSION: "([\d.]+)"/, read('app/project.yml')),
    'CHANGELOG.md top section': found(/^## ([\d.]+)$/m, read('CHANGELOG.md')),
  };
  // The generated project must match project.yml: run xcodegen after the bump.
  const pbx = [...read('app/Dibs.xcodeproj/project.pbxproj').matchAll(/MARKETING_VERSION = ([\d.]+);/g)].map(m => m[1]);
  assert.ok(pbx.length, 'no MARKETING_VERSION in app/Dibs.xcodeproj/project.pbxproj');
  for (const [i, v] of pbx.entries()) places[`app/Dibs.xcodeproj/project.pbxproj MARKETING_VERSION #${i + 1} (run xcodegen in app/)`] = v;
  const wrong = Object.entries(places).filter(([, v]) => v !== VERSION).map(([where, v]) => `${where}: ${v ?? 'not found'}`);
  assert.deepEqual(wrong, [], `src/version.mjs says ${VERSION}, but:\n  ${wrong.join('\n  ')}`);
  // install.ps1 follows the release, or stays pinned to an older one with that one's sum written in
  // (Windows stayed on 0.0.181 while 0.0.194's Windows tests failed).
  const ps1 = read('install.ps1');
  const v = found(/^\s*\$DefaultVersion = 'v([\d.]+)'/m, ps1), sum = found(/^\s*\$DefaultSha256 = '([0-9a-f]*)'/m, ps1);
  if (v === VERSION) assert.equal(sum, '', 'release.sh writes the sum into install.ps1: leave $DefaultSha256 empty');
  else assert.match(sum ?? '', /^[0-9a-f]{64}$/, `install.ps1 says v${v}, not ${VERSION}: pinned to an older release, it needs that release's sum in $DefaultSha256`);
});


// package.json exists only so npm i -g @dibssoftware/dibs works: nothing to install and
// nothing that runs on the installing machine.
test('package.json has no dependencies and no scripts, and ships the folders install.sh ships', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'scripts']) assert.equal(pkg[k], undefined, `package.json has ${k}`);
  assert.equal(pkg.bin.dibs, 'bin/dibs.mjs');
  for (const f of ['bin/', 'src/', 'LICENSE']) assert.ok(pkg.files.includes(f), `package.json files lacks ${f}`);
});

// 0.0.197's shared list was in a file the generated project didn't know, so the app wouldn't have built.
test('the Xcode project has every Swift file: run xcodegen in app/ after adding one', () => {
  const pbx = read('app/Dibs.xcodeproj/project.pbxproj');
  const swift = fs.readdirSync(path.join(ROOT, 'app'), { recursive: true }).map(String).filter(f => /^(Dibs|Phone|Widgets|Notify\w*|Shared)[\\/].*\.swift$/.test(f));
  assert.ok(swift.length > 20, String(swift.length));
  assert.deepEqual(swift.filter(f => !pbx.includes(` ${path.basename(f)} `)), []);
});

// The page's files were in neither the tarball nor the npm package until 0.0.198, so it failed for everyone
// who installed dibs, and nobody saw: every check here ran from the checkout. This runs what ships.
test('what people download runs: the page and its files, from exactly what release.sh and npm pack', { skip: process.platform === 'win32' && 'tar and a unix shell stand in for the installer' }, async t => {
  const top = read('release.sh').match(/"\$TAG" ([\w. -]+?) \| gzip/)[1].split(' ');
  const npm = JSON.parse(read('package.json')).files.filter(f => !f.startsWith('!')).map(f => f.replace(/\/$/, ''));
  assert.deepEqual([...npm].sort(), [...top].sort(), 'npm and the install script ship the same things');
  // From a clone or a git host the installers copy the folders one by one: the same ones.
  const copied = [...read('install.sh').matchAll(/for f in ([\w. -]+); do/g)].map(m => m[1].split(' '));
  copied.push([...read('install.ps1').match(/foreach \(\$f in ([^)]+)\)/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]));
  assert.equal(copied.length, 3);
  for (const list of copied) assert.deepEqual(list, top);
  const dir = tmp(t, 'shipped'), home = tmp(t, 'shipped-home'), p = await port();
  for (const f of top) fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
  const web = bg(t, home, ['web', '--port', String(p)], { bin: path.join(dir, 'bin', 'dibs.mjs'), env: { DIBS_FAKE_SIMCTL: undefined } });
  await until(() => { assert.equal(web.exitCode, null, web.err); return answers(p); });
  const page = await (await fetch(`http://127.0.0.1:${p}/`)).text();
  const files = [...page.matchAll(/(?:src|href)="(\/web\/[^"]+)"/g)].map(m => m[1]);
  assert.ok(files.length > 4, page.slice(0, 200));
  for (const f of files) assert.equal((await fetch(`http://127.0.0.1:${p}${f}`)).status, 200, f);
});
