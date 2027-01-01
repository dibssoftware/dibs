// No new simulators (src/newsim.mjs): the hook turns away an agent's command that makes or erases one, and a job's
// own xcrun does the same for the scripts in it, which never pass the hook.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp, sync, posixOnly, HOOK, env } from './helpers.mjs';
import { execFileSync } from 'node:child_process';
import { makes } from '../src/newsim.mjs';
import { split } from '../src/guard.mjs';
import { userApps, resets, trim } from '../src/simctl.mjs';

test('which commands make or erase a simulator', () => {
  for (const [cmd, sub] of [['xcrun simctl create "Test 16" "iPhone 16"', 'create'], ['cd app && xcrun simctl erase all', 'erase'], ['xcrun simctl --set /tmp/d clone A B', 'clone'],
    ['U=$(xcrun simctl create t "iPhone 17")', 'create'], ['dibs run sim-own -m "make one for the test" -- xcrun simctl create t "iPhone 17"', 'create'], ['/usr/bin/xcrun simctl erase $SIM', 'erase'],
    ["dibs run sim-own -m 'one of my own' -- sh -c 'U=$(xcrun simctl create t x); xcrun simctl boot $U'", 'create'], ['bash -lc "xcrun simctl erase all"', 'erase'], ['echo `xcrun simctl clone A B`', 'clone'],
    ['echo "made $(xcrun simctl create t x)"', 'create'], ['DEV=/x xcrun simctl erase all', 'erase'], ['if xcrun simctl create t x; then echo ok; fi', 'create']])
    assert.equal(makes(cmd, split), sub, cmd);
  for (const cmd of ['xcrun simctl list', 'xcrun simctl delete unavailable', 'grep -n "simctl create" run.sh', 'echo simctl create', 'xcrun simctl launch booted create', 'git commit -m "no simctl erase"',
    // Text that only mentions it, as in a note, a commit message or a search.
    "python3 - <<'E'\ntext = '''`simctl create` and $(xcrun simctl erase all) are turned away'''\nE", "cat > notes.md <<'E'\nNever run `xcrun simctl create`.\nxcrun simctl erase all\nE",
    "git commit -m 'turn away `xcrun simctl create`'", 'git commit -m "turn away \\`xcrun simctl create\\` in $PWD"', 'rg -n -- simctl create', "echo 'U=$(xcrun simctl create t x)' >> doc.md", '# xcrun simctl create t x'])
    assert.equal(makes(cmd, split), null, cmd);
});

test('the hook turns it away with how to borrow one, and lets it through with no limit', t => {
  const home = tmp(t), ask = command => {
    const out = execFileSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'Bash', tool_input: { command }, cwd: home }), env: env(home), encoding: 'utf8' });
    return out ? JSON.parse(out).hookSpecificOutput : null;
  };
  const no = ask('xcrun simctl create "My phone" "iPhone 17"');
  assert.equal(no.permissionDecision, 'deny');
  assert.match(no.permissionDecisionReason, /simctl create is turned away: .*about 8 GB.*This Mac keeps 3 and opens them again\. Borrow one: dibs run sim-own/);
  assert.notEqual(ask('xcrun simctl delete unavailable')?.permissionDecision, 'deny');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ resources: { 'sim-own': { pool: { max: 0 } } } }));
  assert.notEqual(ask('xcrun simctl create "My phone" "iPhone 17"')?.permissionDecision, 'deny');
});

test("a script in a dibs job can't make one either; everything else goes to the real xcrun", { skip: posixOnly('a shell script stands in for xcrun') }, t => {
  const home = tmp(t), bin = tmp(t, 'bin'), real = path.join(bin, 'xcrun'), script = path.join(home, 'part.sh');
  fs.writeFileSync(real, '#!/bin/sh\necho "real: $*"\n', { mode: 0o755 });
  fs.writeFileSync(script, 'xcrun simctl create t "iPhone 17"; echo "exit $?"\nxcrun simctl --set /tmp/x erase all; echo "exit $?"\nxcrun simctl launch booted create\nxcrun --sdk iphonesimulator clang -o create a.c\nxcrun simctl list devices\n');
  const run = () => sync(home, ['run', '-m', 'check how dibs handles this', 'test', '--', 'sh', script], { env: { DIBS_XCRUN: real, PATH: `${bin}:${process.env.PATH}` } });
  const r = run();
  assert.equal(r.out, 'exit 78\nexit 78\nreal: simctl launch booted create\nreal: --sdk iphonesimulator clang -o create a.c\nreal: simctl list devices\n', r.err);
  assert.match(r.err, /simctl create is turned away/);
  assert.match(r.err, /simctl erase is turned away/);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ resources: { 'sim-own': { pool: { max: 0 } } } }));
  fs.rmSync(path.join(home, 'bin'), { recursive: true });
  assert.match(run().out, /^real: simctl create t iPhone 17\n/);
  assert.ok(!fs.existsSync(path.join(home, 'bin', 'xcrun')));
});

test('what comes off between two agents: every app that is not Apple\'s, and nothing outside that simulator', () => {
  const list = `{
    "com.apple.Bridge" =     {
        ApplicationType = System;
        CFBundleIdentifier = "com.apple.Bridge";
        GroupContainers =         {
            "group.com.apple.bridge" = "file:///x/";
        };
    };
    "com.example.app" =     {
        ApplicationType = User;
        CFBundleDisplayName = "My = {App}";
        CFBundleIdentifier = "com.example.app";
        GroupContainers =         {
            "group.com.example" = "file:///y/";
        };
    };
    "com.example.appUITests.xctrunner" =     {
        ApplicationType = User;
    };
}`;
  assert.deepEqual(userApps(list), ['com.example.app', 'com.example.appUITests.xctrunner']);
  assert.deepEqual(userApps('{\n}'), []);
  assert.ok(resets('U-1').every(a => a[1] === 'U-1'));
  assert.ok(!resets('U-1').some(a => a.includes('keychain')), 'a keychain is never reset, not even a simulator\'s');
});

test("Apple's old wallpapers go once they've piled up, and nothing else in the simulator", t => {
  const data = tmp(t), put = (f, n) => { const p = path.join(data, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'.repeat(n)); };
  put('Library/Application Support/PRBPosterExtensionDataStore/61/Extensions/a/versions/1/snap.atx', 900);
  put('Library/Application Support/PRBPosterExtensionDataStore/61/b', 200);
  put('Library/Application Support/Other/keep', 5000);
  put('Library/Preferences/com.apple.x.plist', 5000);
  put('Containers/Data/keep', 5000);
  assert.equal(trim(data, 2000), 0);
  assert.equal(trim(data, 1000), 1100);
  assert.ok(!fs.existsSync(path.join(data, 'Library/Application Support/PRBPosterExtensionDataStore')));
  for (const f of ['Library/Application Support/Other/keep', 'Library/Preferences/com.apple.x.plist', 'Containers/Data/keep']) assert.ok(fs.existsSync(path.join(data, f)), f);
  assert.equal(trim(path.join(data, 'nothing here')), 0);
});

test('another xcrun on the PATH, a wrapper of the person\'s own, is asked next, and never sent around in circles', { skip: posixOnly('shell scripts stand in for xcrun') }, t => {
  const home = tmp(t), own = tmp(t, 'own'), apple = path.join(tmp(t, 'apple'), 'xcrun');
  fs.writeFileSync(apple, '#!/bin/sh\necho "apple: $*"\n', { mode: 0o755 });
  // It looks up xcrun on the PATH again, and finds the one dibs put first.
  fs.writeFileSync(path.join(own, 'xcrun'), '#!/bin/sh\necho own\nexec xcrun "$@"\n', { mode: 0o755 });
  const r = sync(home, ['run', '-m', 'check how dibs handles this', 'test', '--', 'xcrun', 'simctl', 'list'], { env: { DIBS_XCRUN: apple, PATH: `${own}:${process.env.PATH}` } });
  assert.equal(r.out, 'own\napple: simctl list\n', r.err);
});
