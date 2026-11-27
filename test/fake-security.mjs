#!/usr/bin/env node
// Plays macOS's security CLI for dibs secret (src/vault.mjs) under DIBS_SECURITY, so no test
// touches a real Keychain. Items live in the JSON file DIBS_FAKE_KEYCHAIN; every argv is
// appended to <that file>.argv, so a test can check a value never went on a command line.
import fs from 'node:fs';

const FILE = process.env.DIBS_FAKE_KEYCHAIN;
const items = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } };
const save = x => fs.writeFileSync(FILE, JSON.stringify(x));
fs.appendFileSync(`${FILE}.argv`, JSON.stringify(process.argv.slice(2)) + '\n');

// Words as security -i reads them: spaces split, double quotes group.
const words = line => [...line.matchAll(/"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2]);
const opt = (w, f) => { const i = w.indexOf(f); return i >= 0 ? w[i + 1] : null; };

function one(w) {
  const [verb] = w;
  const key = `${opt(w, '-s')}|${opt(w, '-a')}`;
  const all = items();
  if (verb === 'add-generic-password') {
    if (!w.includes('-U') && key in all) { process.stderr.write('security: SecKeychainItemCreateFromContent: The specified item already exists in the keychain.\n'); return 45; }
    all[key] = Buffer.from(opt(w, '-X'), 'hex').toString('utf8');
    save(all);
    return 0;
  }
  if (verb === 'find-generic-password') {
    if (!(key in all)) { process.stderr.write('security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n'); return 44; }
    process.stdout.write(`${all[key]}\n`);
    return 0;
  }
  if (verb === 'delete-generic-password') {
    if (!(key in all)) return 44;
    delete all[key];
    save(all);
    return 0;
  }
  process.stderr.write(`fake security: no ${verb}\n`);
  return 1;
}

const argv = process.argv.slice(2);
if (argv[0] === '-i') {
  let code = 0;
  for (const line of fs.readFileSync(0, 'utf8').split('\n')) if (line.trim()) code = one(words(line)) || code;
  process.exit(code);
}
process.exit(one(argv));
