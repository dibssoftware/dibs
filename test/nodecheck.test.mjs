import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { unpatched } from '../src/nodecheck.mjs';
import { NODE } from '../src/ondemand.mjs';

test('Node versions with known holes are named; fixed ones pass', () => {
  for (const v of ['22.20.0', '22.23.4', 'v24.22.1', '26.15.0', '26.12.1', '20.19.0', '25.9.0', '23.11.1', '18.0.0']) {
    assert.match(unpatched(v), /CVE-2026-111497/, v);
  }
  for (const v of ['22.24.0', '22.24.1', '24.24.0', '24.25.0', 'v26.15.1', '26.16.0', '27.0.0']) {
    assert.equal(unpatched(v), null, v);
  }
  assert.match(unpatched('25.9.0'), /gets no fix/);
  assert.match(unpatched('22.23.4'), /Upgrade to 22\.24\.0/);
});

test('the Node pinned for boat VMs is a fixed one', () => {
  assert.equal(unpatched(NODE.version), null);
  assert.equal(NODE.file, `node-${NODE.version}-linux-x64.tar.xz`);
});

// install.ps1 only runs on Windows, so its numbers are read here, where every machine checks them.
test('install.ps1 has the same oldest Node versions as dibs', () => {
  const ps1 = fs.readFileSync(new URL('../install.ps1', import.meta.url), 'utf8');
  const floors = [...ps1.match(/\$fixed = @\{(.*?)\}/)[1].matchAll(/(\d+) = @\((\d+), (\d+)\)/g)].map(m => m.slice(1).map(Number));
  assert.deepEqual(floors.map(f => f[0]), [22, 24, 26]);
  for (const [line, minor, patch] of floors) {
    assert.equal(unpatched(`${line}.${minor}.${patch}`), null, `${line}.${minor}.${patch}`);
    const before = patch ? `${line}.${minor}.${patch - 1}` : `${line}.${minor - 1}.99`;
    assert.notEqual(unpatched(before), null, before);
  }
});
