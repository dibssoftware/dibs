// Shared output folders (src/files.mjs sharedNudge): a command that writes or
// deletes in a folder another agent wrote into lately hears who, with the hold
// that makes them take turns. Never a refusal. An old web agent's preview server
// wrote into a folder another agent kept its screenshots in and deleted them.
// Also: -p low's network slowdown on macOS is in dibs help.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
// helpers first: it points DIBS_HOME at a temp folder before any src module loads.
import { HOOK, tmp, sync, gitProject, realPath, posixFile } from './helpers.mjs';

const test = posixFile(nodeTest, 'rm and redirects as the shell reads them');

// The hook binary, as Claude Code runs it for a session's agent.
function hook(home, input) {
  const env = { ...process.env, DIBS_HOME: home, DIBS_SESSIONS: path.join(home, 'sessions') };
  delete env.DIBS_AGENT;
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'PreToolUse', permission_mode: 'default', ...input }), encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
  return { said: out?.additionalContext || '', decision: out?.permissionDecision || null, ms: Date.now() - t0 };
}
const bash = (session, cwd, command, more = {}) => ({ session_id: session, cwd, tool_name: 'Bash', tool_input: { command }, ...more });

test('a command that deletes or writes in a folder another agent wrote into lately hears who and how to take turns, once; its own folders and its own files say nothing', t => {
  const home = tmp(t), proj = gitProject(t, { 'shots/.keep': '' });
  fs.mkdirSync(path.join(home, 'sessions'));
  fs.writeFileSync(path.join(home, 'sessions', '123.json'), JSON.stringify({ pid: 123, sessionId: 'sess-shots', name: 'screenshot-agent' }));

  assert.equal(hook(home, bash('sess-shots', proj, 'echo png > shots/home.png')).said, '', 'nobody else writes there');
  assert.equal(hook(home, bash('sess-shots', proj, 'rm -f shots/home.png')).said, '', "an agent's own files are its own");

  // The web agent's cleanup of the same folder.
  const rm = hook(home, bash('sess-web', proj, 'rm -rf shots/*.png'));
  assert.equal(rm.decision, null, 'a nudge, never a refusal');
  assert.match(rm.said, /^dibs: screenshot-agent wrote into shots just now \(home\.png\), and this command deletes there, so it may take or overwrite that agent's files\. If you share the folder, take turns: dibs hold 'files:shots\/\*\*' -m "what you'll write there", or ask them\. Or use a folder of your own\.$/);
  assert.equal(hook(home, bash('sess-web', proj, 'rm -rf shots/*.png')).said, '', 'told once, not on every call');

  // A preview server's build written into the folder, by another subagent of the same session: told too.
  const sub = hook(home, bash('sess-shots', proj, 'cp dist/index.html shots/', { agent_id: 'a7', agent_type: 'web-preview' }));
  assert.match(sub.said, /^dibs: your main thread wrote into shots just now \(home\.png\), and this command writes there/);

  // Deleting a whole folder above it counts; a folder nobody else wrote into doesn't.
  assert.match(hook(home, bash('sess-other', proj, `rm -rf ${path.join(proj, 'shots')}`)).said, /screenshot-agent wrote into shots/);
  assert.equal(hook(home, bash('sess-web', proj, 'echo x > notes/todo.txt')).said, '');
});

test('edits are noted but never nudged, and a writer quiet for 15 minutes no longer counts', t => {
  const home = tmp(t), proj = gitProject(t, { 'out/.keep': '' });
  const root = realPath(proj);
  assert.equal(hook(home, { session_id: 'sess-a', cwd: proj, tool_name: 'Write', tool_input: { file_path: path.join(proj, 'out/report.html') } }).said, '');
  assert.equal(hook(home, { session_id: 'sess-b', cwd: proj, tool_name: 'Edit', tool_input: { file_path: path.join(proj, 'out/report.html') } }).said, '', 'an edit is seen file by file: no nudge');
  assert.match(hook(home, bash('sess-c', proj, 'rm out/report.html')).said, /session sess-a wrote into out just now \(report\.html\)|session sess-b wrote into out/);

  // Both writers' notes 16 minutes old: they've moved on.
  const file = path.join(home, 'writers.json');
  const book = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const ws of Object.values(book.dirs)) for (const w of Object.values(ws)) w.at -= 16 * 6e4;
  book.told = {};
  fs.writeFileSync(file, JSON.stringify(book));
  assert.equal(hook(home, bash('sess-d', proj, 'rm out/report.html')).said, '');
  assert.ok(Object.keys(book.dirs).every(d => d.startsWith(root)), 'folders are kept by their real path');
});

test("dibs help says -p low and idle slow a job's network on macOS, and to upload at -p normal", t => {
  const home = tmp(t);
  assert.match(sync(home, ['help'], { env: { AI_AGENT: '1' } }).out, /low and idle run at background priority, which on macOS also slows disk and network: uploads and deploys at -p normal\./);
  assert.match(sync(home, ['help', 'all']).out, /On macOS background priority slows a job's disk and its new network connections too, not just CPU:\s+an upload, download or deploy runs at -p normal/);
});
