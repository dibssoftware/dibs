// app.dibs.cc/account as a person goes through it: a new account, its first passkey, adding Macs.
// The page's own scripts, the relay's account code and each Mac's half run together
// (test/page-browser.mjs); the browser, the mail and the network are stand-ins.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { relay, mac, browser } from './page-browser.mjs';
import { authenticator } from '../relay/test/authenticator.mjs';
import { b64u, unb64u } from '../relay/src/webauthn.js';

const ME = 'person@example.com';
// Touch ID that says yes, with a PRF output, as Safari gives one.
async function touchId() {
  const a = await authenticator(), prf = crypto.randomBytes(32);
  return { create: async ({ publicKey }) => {
    const r = await a.create({ challenge: b64u(publicKey.challenge) });
    return { response: { clientDataJSON: unb64u(r.clientDataJSON), attestationObject: unb64u(r.attestationObject) }, getClientExtensionResults: () => ({ prf: { results: { first: prf } } }) };
  }, get: () => new Promise(() => {}) };
}
async function skipPasskey(p) { await p.at('passkey-offer'); await p.click('offer-skip'); await p.click('offer-skip-sure'); }

test('a new account can add the passkey it is offered first, before it has any Mac', async () => {
  const r = relay(), p = browser(r, { passkeys: await touchId() }).open();
  await p.signIn(ME);
  await p.at('passkey-offer');
  await p.click('offer-add');
  await p.at('signed-in');
  await p.says(/^Passkey added/);
  assert.deepEqual(r.refused, [], 'the relay turned nothing down');
});

test('skipping the passkey opens the account with no error left on the page, and says which account it is', async () => {
  const r = relay(), p = browser(r, { passkeys: { create: async () => { throw Object.assign(new Error('x'), { name: 'NotAllowedError' }); }, get: () => new Promise(() => {}) } }).open();
  await p.signIn(ME);
  await p.at('passkey-offer');
  await p.click('offer-add');
  await p.says(/No passkey was added/);
  await skipPasskey(p);
  await p.at('signed-in');
  assert.equal(p.status(), '');
  assert.deepEqual(p.macs(), ['No Macs on this account yet.']);
  assert.match(p.$('signed-in-as').textContent, /person@example\.com/);
  assert.deepEqual(r.refused, []);
});

test('a Mac\'s link opened before signing in is kept: after sign-in the page asks, and yes adds that Mac by name', async t => {
  const r = relay(), m = await mac(t, r, 'Studio-Mac.local'), b = browser(r, { passkeys: await touchId() });
  const p = b.open(m.link());
  await p.at('signed-out');
  await p.signIn(ME);
  await skipPasskey(p);
  await p.at('join');
  assert.deepEqual(Object.keys(m.relayJson().accounts || {}), [], 'nothing joined by opening the link');
  await p.click('join-yes');
  await p.at('signed-in');
  await p.says(/^Added\./);
  assert.match(p.macs().join(), /^Studio-Mac fingerprint/);
  const on = m.cli('connect', '--accounts').out;
  assert.match(on, /dibs account person@example\.com, joined/);
  // Made without --allow-actions: the account's browsers look, and can't act or talk.
  const [d] = Object.values(m.relayJson().devices);
  assert.deepEqual([d.acct, d.act, d.talk], [true, undefined, undefined]);
  assert.match(m.cli('connect', '--list').out, /account: .*look only/);
});

test('signing in from the emailed link, in another tab, carries on with the Mac\'s link too', async t => {
  const r = relay(), m = await mac(t, r, 'mini'), b = browser(r);
  const first = b.open(m.link());
  await first.at('signed-out');
  first.$('email').value = ME;
  await first.$('email-form').fire('submit');
  await first.at('code');
  const second = b.open(r.mail.at(-1).text.match(/#signin=[A-Za-z0-9_-]{43}/)[0]);
  await second.at('join');
  await second.click('join-yes');
  await second.says(/^Added\./);
  assert.equal(second.macs().length, 1);
});

test('saying no to a Mac\'s link adds nothing, gives that Mac nothing, and the link isn\'t asked about again', async t => {
  const r = relay(), m = await mac(t, r, 'someone-elses'), b = browser(r), p = b.open();
  await p.signIn(ME);
  await p.at('signed-in');
  await p.go(m.link());
  await p.at('join');
  await p.click('join-no');
  await p.at('signed-in');
  await p.says(/^Not added/);
  assert.deepEqual(p.macs(), ['No Macs on this account yet.']);
  assert.deepEqual([m.relayJson().accounts || {}, m.relayJson().devices || {}], [{}, {}]);
  await b.open().at('signed-in');
});

test('two Macs, each with its own link, are both on the account', async t => {
  const r = relay(), p = browser(r).open(), a = await mac(t, r, 'MacBook-Pro.local'), b = await mac(t, r, 'Mac-mini.local');
  await p.signIn(ME);
  await p.at('signed-in');
  for (const m of [a, b]) {
    await p.go(m.link());
    await p.at('join');
    await p.click('join-yes');
    await p.says(/^Added\./);
  }
  assert.deepEqual(p.macs().map(x => x.split(' ')[0]), ['MacBook-Pro', 'Mac-mini']);
  for (const m of [a, b]) assert.match(m.cli('connect', '--accounts').out, /person@example\.com/);
});

test('a Mac\'s link works once: opened again, the page says it was used and adds nothing', async t => {
  const r = relay(), m = await mac(t, r, 'mini'), p = browser(r).open();
  await p.signIn(ME);
  await p.at('signed-in');
  const link = m.link();
  await p.go(link);
  await p.at('join');
  await p.click('join-yes');
  await p.says(/^Added\./);
  await p.go(link);
  await p.at('join');
  await p.click('join-yes');
  await p.says(/already used or has expired/);
  assert.equal(p.macs().length, 1);
});

test('an account left unfinished in another browser can be set up here; the first browser is signed out', async t => {
  const r = relay(), first = browser(r), second = browser(r), m = await mac(t, r, 'mini');
  const a = first.open();
  await a.signIn(ME);
  await a.at('signed-in');
  const p = second.open(m.link());
  await p.signIn(ME);
  await p.at('start-over');
  await p.click('start-over');
  await p.at('join');
  await p.click('join-yes');
  await p.says(/^Added\./);
  await first.open().at('signed-out');
});

test('an account with a Mac is never started over: a new browser asks a Mac for the key', async t => {
  const r = relay(), m = await mac(t, r, 'mini'), a = browser(r).open(m.link());
  await a.signIn(ME);
  await a.at('join');
  await a.click('join-yes');
  await a.says(/^Added\./);
  const p = browser(r).open();
  await p.signIn(ME);
  await p.at('need-key');
  await p.click('start-over');
  await p.says(/has a Mac or a passkey/);
  assert.equal(a.macs().length, 1);
});
