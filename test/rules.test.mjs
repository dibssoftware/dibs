// The rules every agent gets first come from one place, src/primer.mjs: the
// session primer, the top of the dibs skill and docs/reference.md's "Tell your agents" carry
// the same words. If this fails, run: node -e "import('./src/primer.mjs').then(m => m.writeRules())"
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './helpers.mjs';
import { DOCS, marked } from '../src/primer.mjs';
import { dibsMd } from '../src/notes.mjs';

const ROOT = path.join(import.meta.dirname, '..');

test('the skill and docs/reference.md carry the primer\'s rules word for word', () => {
  for (const [f, make] of Object.entries(DOCS)) assert.ok(fs.readFileSync(path.join(ROOT, f), 'utf8').includes(marked(make())), `${f} is out of date with src/primer.mjs`);
});

test('exit 78 (refused, nothing ran) is explained once each in dibs help all, the reference table and the skill\'s table, for every command that gives it', () => {
  const help = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'dibs.mjs'), 'help', 'all'], { encoding: 'utf8' }).stdout;
  const ref = fs.readFileSync(path.join(ROOT, 'docs', 'reference.md'), 'utf8');
  const skill = fs.readFileSync(path.join(ROOT, 'skills', 'dibs', 'SKILL.md'), 'utf8');
  for (const [where, text, row] of [['dibs help all', help, /^78 /gm], ['docs/reference.md', ref, /^\| 78 \|/gm], ['SKILL.md', skill, /^\| 78 \|/gm]]) {
    assert.equal(text.match(row)?.length, 1, `${where}: one entry for 78`);
    const entry = text.slice(text.search(row)).split(/\n(?=\d|\|)/)[0];
    for (const cmd of ['secret run', 'spend check', 'env:prod|one-way environment']) assert.match(entry, new RegExp(cmd), `${where} names ${cmd}`);
  }
});

test('the skill opens with the rules, then what agents get wrong, and everything else is reference below them', () => {
  const skill = fs.readFileSync(path.join(ROOT, 'skills', 'dibs', 'SKILL.md'), 'utf8');
  const fold = skill.indexOf('## When you need it');
  assert.ok(fold > 0);
  assert.ok(skill.indexOf('<!-- dibs:rules:end -->') < skill.search(/^## /m), 'the rules come before any section');
  for (const later of ['dibs later <res> --at', 'dibs pair', '--one-way "', '| 76 |']) assert.ok(skill.indexOf(later) > fold, later);
  assert.doesNotMatch(dibsMd(ROOT), /dibs:rules/, 'dibs.md has no markers in it');
});

// "The instructions every agent is told to read": 288 lines, and agents still got --mem, time
// limits and long jobs wrong, since none of it was near the top (the person's review, 2026-11-28).
test('dibs.md is short and leads with what agents get wrong', () => {
  const md = dibsMd(ROOT);
  const lines = md.split('\n');
  assert.ok(lines.length < 120, `${lines.length} lines`);
  const fold = md.indexOf('## When you need it');
  const at = re => md.search(re);
  for (const re of [/^### Choosing the resource/m, /^### -m$/m, /^### --mem, and how dibs measures memory/m, /^### Time limits/m,
    /^### Long jobs: run them in the background/m, /^### Checkpoints and progress/m, /^### Finding and stopping a job/m,
    /^### Exit codes you will hit/m, /^### Shared output folders: file leases/m]) {
    assert.ok(at(re) > 0 && at(re) < fold, `${re} above "When you need it"`);
  }
  for (const code of ['75', '74', '78']) assert.ok(md.indexOf(`| ${code} |`) < fold, `exit ${code} up top`);
  assert.match(md, /docs[\\/]agents\.md/, 'it says where the rest is');
});
