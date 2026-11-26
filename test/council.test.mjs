// dibs council: several headless agents answer one question, and their answers
// are combined. test/fake-agent.mjs stands in for claude and codex on PATH, so
// the real argument lists dibs builds are what it reads, and no model is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp, sync, bg, until, nodeWrapper, posixOnly } from './helpers.mjs';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-agent.mjs');
// The fake agents are sh scripts; PATH lookups and the 127 check are POSIX here.
const skip = posixOnly('the fake agents are sh scripts on PATH');

function setup(t, config) {
  const h = tmp(t, 'council');
  const bin = path.join(h, 'fakebin');
  fs.mkdirSync(bin);
  for (const name of ['claude', 'codex']) nodeWrapper(bin, name, FAKE);
  if (config) fs.writeFileSync(path.join(h, 'config.json'), JSON.stringify(config));
  const log = path.join(h, 'calls.jsonl');
  const opts = (extra = {}) => ({ ...extra, env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_AGENT_LOG: log, CLAUDE_BIN: undefined, ...extra.env } });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
  const council = (args, extra) => sync(h, ['council', ...args], opts(extra));
  const lastRun = () => JSON.parse(council(['show', JSON.parse(council(['list', '--json']).out)[0].id, '--json']).out);
  return { h, opts, calls, council, lastRun };
}

test('merge: each voice answers on its own agent, and the synthesis keeps the split without naming the vendors', { skip }, t => {
  const c = setup(t);
  assert.doesNotMatch(sync(c.h, [], c.opts()).out, /council budget/, 'an unused council budget stays off the board');
  const r = c.council(['Should we ship?', '--voices', 'skeptic,builder', '--via', 'claude,codex']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^skeptic \(claude\): skeptic thinks yes$/m);
  assert.match(r.out, /^builder \(codex\): builder thinks no$/m);
  assert.match(r.out, /SPLIT: skeptic vs builder/);
  const calls = c.calls();
  assert.equal(calls.length, 3);
  const skeptic = calls.find(x => x.seat === 'skeptic');
  assert.equal(skeptic.cli, 'claude');
  assert.match(skeptic.system, /You look for why this is wrong/, 'claude gets the voice as its system prompt');
  const builder = calls.find(x => x.seat === 'builder');
  assert.equal(builder.cli, 'codex');
  assert.match(builder.prompt, /^You would build and maintain this[\s\S]*Question: Should we ship\?$/, 'codex has no system prompt flag: the voice goes before the question');
  assert.ok(builder.args.includes('read-only'), 'codex runs in its read-only sandbox');
  const judge = calls.find(x => x.seat === 'judge');
  assert.match(judge.prompt, /--- skeptic\nskeptic says hello/);
  assert.match(judge.prompt, /--- builder\nbuilder says hello/);
  assert.doesNotMatch(judge.prompt, /codex|claude/i, 'the judge never learns which company made which answer');
  const run = c.lastRun();
  assert.equal(run.question, 'Should we ship?');
  assert.deepEqual(run.seats.map(s => [s.name, s.agent]), [['skeptic', 'claude'], ['builder', 'codex']]);
  assert.equal(run.rounds[0].length, 2);
  assert.equal(run.rounds[0].find(a => a.seat === 'builder').tokens, 1234, "codex's token count is kept");
  assert.match(run.result.text, /ANSWER: go with skeptic/);
  assert.equal(run.state, 'done');
  // Every call was a quota:council job: three tokens gone from the hour's 60.
  assert.match(sync(c.h, [], c.opts()).out, /^council budget +57(\.\d)? of 60 left/m);
});

test('the council budget: a call that cannot get it in time never runs, and the council exits 75 with the answers kept', { skip }, t => {
  const c = setup(t, { quotas: { council: { per: '1h', limit: 2 } } });
  const r = c.council(['Ship?', '--voices', 'skeptic,builder', '--max-wait', '2s']);
  assert.equal(r.code, 75, r.err);
  assert.match(r.err, /the synthesis failed \(waited too long for the council budget/);
  assert.equal(c.calls().filter(x => x.seat === 'judge').length, 0, 'the judge never started');
  const run = c.lastRun();
  assert.equal(run.rounds[0].filter(a => a.text).length, 2);
  assert.equal(run.state, 'failed');
});

test('debate: posts reply to posts, votes count except on your own, and a judge rules', { skip }, t => {
  const c = setup(t);
  const r = c.council(['Ship?', '--voices', 'skeptic,builder,user', '--via', 'claude,codex', '--mode', 'debate', '--rounds', '2']);
  assert.equal(r.code, 0, r.err);
  // The fake votes +#2 -#1 from everyone: skeptic's own -#1 and builder's own +#2 don't count.
  assert.match(r.out, /^ {2}#1 skeptic \[-2\] skeptic thinks yes$/m);
  assert.match(r.out, /^ {2}#2 builder \[\+2\] builder thinks no$/m);
  assert.match(r.out, /^ {4}#5 builder \[0\] builder holds after the debate$/m, "a reply sits under the post it answers");
  assert.match(r.out, /^ {2}#4 skeptic/m, 'a reply to your own post is no reply');
  assert.match(r.out, /VERDICT: ship it\./);
  const calls = c.calls();
  assert.equal(calls.length, 7);
  const second = calls.find(x => x.seat === 'user' && /Write your next post/.test(x.prompt));
  assert.match(second.prompt, /#1 skeptic \(score 0\):\nskeptic says hello/);
  assert.match(second.prompt, /#2 builder \(score 0\):\nbuilder says hello/);
  assert.match(calls.find(x => x.seat === 'judge').prompt, /#1 skeptic \(score -2\)/, 'the judge sees the votes');
});

test("critique: each voice reads the others' answers, not its own, and the summary shows who changed", { skip }, t => {
  const c = setup(t);
  const r = c.council(['Ship?', '--voices', 'skeptic,builder', '--mode', 'critique']);
  assert.equal(r.code, 0, r.err);
  const second = c.calls().find(x => x.seat === 'skeptic' && /The other advisers answered/.test(x.prompt));
  assert.match(second.prompt, /--- builder\nbuilder says hello/);
  assert.doesNotMatch(second.prompt, /--- skeptic/);
  assert.match(r.out, /^skeptic \(claude\): skeptic changed its mind\n {2}first said: skeptic thinks yes$/m);
  assert.equal(c.calls().length, 5);
});

test('a voice whose agent fails shows its error, and the others still answer', { skip }, t => {
  const c = setup(t);
  const r = c.council(['Ship?', '--voices', 'skeptic,builder', '--via', 'claude,codex'], { env: { FAKE_AGENT_FAIL: 'builder' } });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^builder \(codex\): exited 3: boom: the model is down$/m);
  assert.match(r.out, /^skeptic \(claude\): skeptic thinks yes$/m);
  assert.doesNotMatch(c.calls().find(x => x.seat === 'judge').prompt, /--- builder/);
});

test('voices and agents come from council.json: edits are used, unknown names refused, a missing CLI exits 127', { skip }, t => {
  const c = setup(t);
  assert.equal(c.council(['voices']).code, 0);
  const file = path.join(c.h, 'council.json');
  const conf = JSON.parse(fs.readFileSync(file, 'utf8'));
  conf.voices.lawyer = 'VOICE-LAWYER: you read the license first.';
  conf.agents.ghost = { cmd: ['no-such-agent-cli'] };
  fs.writeFileSync(file, JSON.stringify(conf));
  const r = c.council(['Ship?', '--voices', 'lawyer']);
  assert.equal(r.code, 0, r.err);
  assert.match(c.calls()[0].system, /^VOICE-LAWYER/);
  const unknown = c.council(['Ship?', '--voices', 'nope']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /no voice called nope\. Voices: skeptic, builder/);
  const missing = c.council(['Ship?', '--via', 'ghost']);
  assert.equal(missing.code, 127);
  assert.match(missing.err, /no-such-agent-cli isn't installed/);
  assert.equal(c.calls().length, 2, 'nothing ran for the refused councils');
});

test('a live agent is asked with dibs tell and its reply joins the first round; one that never replies is named', { skip }, async t => {
  const c = setup(t);
  assert.equal(sync(c.h, ['say', 'working on the cache'], c.opts({ agent: 'helper' })).code, 0);
  const p = bg(t, c.h, ['council', 'Ship?', '--voices', 'skeptic', '--live', 'helper', '--live-wait', '60s'], c.opts());
  let id;
  await until(() => (id = JSON.parse(c.council(['list', '--json']).out)[0]?.id));
  // The council is listed before its question is written to the thread: wait for the question.
  await until(() => new RegExp(`dibs council reply ${id}`).test(sync(c.h, ['threads', 'read', 'helper'], c.opts()).out));
  const sent = sync(c.h, ['council', 'reply', id, 'Not yet: the eviction bug is open. POSITION: wait a day'], c.opts({ agent: 'helper' }));
  assert.equal(sent.code, 0, sent.err);
  assert.equal(await p.done, 0, p.err);
  assert.match(p.out, /^helper \(live\): wait a day$/m);
  assert.match(c.calls().find(x => x.seat === 'judge').prompt, /--- helper\nNot yet: the eviction bug is open/);
  const late = c.council(['Ship?', '--voices', 'skeptic', '--live', 'helper', '--live-wait', '1s']);
  assert.equal(late.code, 0, late.err);
  assert.match(late.out, /^helper \(live\): didn't reply within 1s/m);
  const done = sync(c.h, ['council', 'reply', id, 'too late'], c.opts({ agent: 'helper' }));
  assert.equal(done.code, 1);
  assert.match(done.err, /has already finished/);
});
