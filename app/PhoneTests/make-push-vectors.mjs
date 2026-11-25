// Test vectors for the notification extension (app/Notify/PushBox.swift): boxes the Mac's own code
// sealed (src/push.mjs sealPush), with the keys that open them and what they say.
//
//   node app/PhoneTests/make-push-vectors.mjs app/PhoneTests/Fixtures/push-vectors.json
//
// The nonces are random, so the file changes each time it's made; every value in it is consistent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dibs-push-vectors-'));
process.env.DIBS_HOME = home;
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
const { sealPush, describe } = await import(path.join(root, 'src/push.mjs'));

const key = Buffer.alloc(32, 7), mid = 'AAECAwQFBgcICQoLDA0ODw', did = 'Bd3fXk9QAAAAAAAAAAAAAA';
const notes = [
  describe([{ kind: 'question', who: 'web-app', text: 'Ship build 123 to TestFlight now?', q: '12', thread: 'web-app', options: ['yes', 'no'] }]),
  describe([{ kind: 'note', who: 'ios-app', text: 'Migration done; "tests" pass /\\ café \u{1F680}\nnext line', thread: 'ios-app' }]),
  describe([{ kind: 'question', who: 'a', text: 'Which?', q: '3', thread: 'a' }, { kind: 'note', who: 'b', text: 'done', thread: 'b' }, { kind: 'halt', who: 'c', text: 'freeze' }]),
];
const out = {
  key: key.toString('base64url'), mid, did,
  boxes: notes.map(n => ({ box: sealPush(key, mid, did, n), note: n })),
};
fs.writeFileSync(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), 'Fixtures/push-vectors.json'), JSON.stringify(out, null, 1) + '\n');
