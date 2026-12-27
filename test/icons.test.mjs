// dibs's icons: icons/*.svg are the drawings, and app/icons.mjs writes what the apps and the page draw from them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { files } from '../app/icons.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8').replaceAll('\r\n', '\n');
const under = dir => fs.readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true }).filter(e => e.isFile())
  .map(e => path.relative(ROOT, path.join(e.parentPath, e.name)).replaceAll('\\', '/'));

test('the apps and the page have the icons as they are drawn now (node app/icons.mjs writes them)', () => {
  const want = files();
  assert.deepEqual(under('app/Icons.xcassets').sort(), [...want.keys()].filter(f => f.startsWith('app/')).sort());
  for (const [f, text] of want) assert.equal(read(f), text, f);
});

// Xcode checks the rest: Image(.x) doesn't compile when x isn't drawn. A tab takes a plain name, which it doesn't check.
test('the iPhone app\'s tabs have an icon each', () => {
  const names = [...read('app/Phone/PhoneApp.swift').matchAll(/\bTab\("\w+", image: "([a-z-]+)"/g)].map(m => m[1]);
  assert.equal(names.length, 3);
  for (const n of names) assert.ok(fs.existsSync(path.join(ROOT, 'icons', `${n}.svg`)), n);
});

test('the apps draw dibs\'s own icons: Apple\'s only for Face ID, the status dots and a pick-one poll', () => {
  const apples = ['app/Dibs', 'app/Phone', 'app/Shared', 'app/Widgets'].flatMap(under).filter(f => f.endsWith('.swift'))
    .flatMap(f => read(f).split('\n').filter(l => /system(Name|Image):/.test(l)).flatMap(l => l.match(/"[a-z0-9]+(\.[a-z0-9]+)*"/g) || []));
  assert.deepEqual([...new Set(apples)].sort(), ['"checkmark.circle.fill"', '"circle"', '"circle.fill"', '"faceid"']);
});

test('the page is served its icons, here and through the relay', () => {
  assert.match(read('src/web.mjs'), /'\/web\/icons\.svg': \['icons\.svg', 'image\/svg\+xml'\]/);
  assert.match(read('relay/build.mjs'), /const FILES = \[[^\]]*'icons\.svg'/);
  assert.doesNotMatch(read('web/icons.svg'), /<script|\son\w+=|href=/);
});
