// What a finished run meant, in one sentence the person reads instead of a command line:
// "Tests pass, 212 of 212", "Build failed in Login.swift: cannot find 'Session' in scope".
// Plain parsers over the end of a run's output, as its agent's transcript kept it (dibs run
// leaves stdout and stderr to the agent, so dibs never stores output itself). Nothing here
// guesses: an output no parser knows gives null, and the caller falls back to the agent's own
// words or the run's -m.
import path from 'node:path';
import { masked } from './util.mjs';

// The end of the output holds every summary line these tools print; a 2 MB log's start never matters.
export const OUTPUT_READ = 64 * 1024;
// An error message as it reaches a phone: the compiler's line, cut.
const ERROR_SHOWN = 120;
// A failing test's name, cut.
const NAME_SHOWN = 60;

const cut = (s, n) => { const x = String(s).replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 3).trimEnd()}...` : x; };
// Token-shaped words never leave the Mac, in a sentence any more than in a command.
const clean = (s, n) => cut(masked(String(s)).replace(/\b[A-Za-z0-9_-]{32,}\b/g, '***'), n);
const ESC = /\u001b\[[0-9;?]*[A-Za-z]/g;
const last = (text, re) => { let m = null; for (const x of text.matchAll(re)) m = x; return m; };
const num = x => Number(String(x).replace(/,/g, ''));

// "3 of 212 tests fail: expired token login, and 2 more"
function failing(failed, total, names, noun = 'tests') {
  const first = names.find(Boolean);
  const verb = failed === 1 ? `${noun.replace(/s$/, '')} fails` : `${noun} fail`;
  const more = failed > 1 ? `, and ${failed - 1} more` : '';
  return `${failed} of ${total} ${verb}${first ? `: ${clean(first, NAME_SHOWN)}${more}` : ''}`;
}
const passing = (n, noun = 'Tests') => `${noun} pass, ${n} of ${n}`;

// The first compiler error: "path:12:5: error: message".
function compileError(text) {
  const m = /^(\S[^\n:]*?\.[A-Za-z]+):\d+(?::\d+)?:\s*(?:fatal )?error:\s*(.+)$/m.exec(text);
  return m && { file: path.basename(m[1]), msg: m[2] };
}

// Each parser takes the output (colours stripped) and the exit code; returns { text, ok } or null.
const PARSERS = [
  // node:test, TAP ("# pass 212") or the spec reporter ("ℹ pass 212").
  t => {
    const pass = last(t, /^(?:#|ℹ) pass (\d+)\s*$/gm), fail = last(t, /^(?:#|ℹ) fail (\d+)\s*$/gm);
    if (!pass || !fail) return null;
    const p = num(pass[1]), f = num(fail[1]);
    if (!f) return { text: passing(p), ok: true };
    const names = [...t.matchAll(/^\s*not ok \d+ - (.+?)\s*(?:#.*)?$/gm)].map(m => m[1])
      .concat([...t.matchAll(/^\s*✖ (.+?)(?: \([\d.]+m?s\))?\s*$/gm)].map(m => m[1]).filter(n => !/^failing tests:?$/.test(n)));
    return { text: failing(f, p + f, names), ok: false };
  },
  // Jest: "Tests:       2 failed, 210 passed, 212 total"
  t => {
    const m = last(t, /^Tests:\s+(.*?)(\d+) total\s*$/gm);
    if (!m) return null;
    const f = num(/(\d+) failed/.exec(m[1])?.[1] || 0), total = num(m[2]);
    if (!f) return { text: passing(num(/(\d+) passed/.exec(m[1])?.[1] || total)), ok: true };
    const names = [...t.matchAll(/^\s*● (.+?)\s*$/gm)].map(x => x[1].split(' › ').at(-1));
    return { text: failing(f, total, names), ok: false };
  },
  // Vitest: " Tests  2 failed | 210 passed (212)"
  t => {
    const m = last(t, /^\s*Tests\s+(.*?)\((\d+)\)\s*$/gm);
    if (!m || !/passed|failed/.test(m[1])) return null;
    const f = num(/(\d+) failed/.exec(m[1])?.[1] || 0), total = num(m[2]);
    if (!f) return { text: passing(total), ok: true };
    const names = [...t.matchAll(/^\s*(?:FAIL|×|✗)\s+\S+\s+>\s+(.+?)\s*$/gm)].map(x => x[1].split(' > ').at(-1));
    return { text: failing(f, total, names), ok: false };
  },
  // pytest: "==== 2 failed, 210 passed, 1 skipped in 3.20s ===="
  t => {
    const m = last(t, /^=+ (.*?\b(?:passed|failed)\b.*?) in [\d.]+s(?: \([^)]*\))? =+\s*$/gm);
    if (!m) return null;
    const p = num(/(\d+) passed/.exec(m[1])?.[1] || 0), f = num(/(\d+) failed/.exec(m[1])?.[1] || 0) + num(/(\d+) errors?/.exec(m[1])?.[1] || 0);
    if (!f) return { text: passing(p), ok: true };
    const names = [...t.matchAll(/^(?:FAILED|ERROR) \S+?::(\S+)/gm)].map(x => x[1]);
    return { text: failing(f, p + f, names), ok: false };
  },
  // Playwright: "  12 passed (41s)" and "  2 failed"
  t => {
    const p = last(t, /^\s+(\d+) passed \([\d.]+m?s\)\s*$/gm);
    const f = last(t, /^\s+(\d+) failed\s*$/gm);
    if (!p && !f) return null;
    const pn = p ? num(p[1]) : 0, fn = f ? num(f[1]) : 0;
    if (!fn) return { text: passing(pn, 'Browser tests'), ok: true };
    const names = [...t.matchAll(/^\s+\d+\) \[[^\]]+\] › .*? › (.+?)\s*(?:─|$)/gm)].map(x => x[1]);
    return { text: `Browser tests: ${failing(fn, pn + fn, names)}`, ok: false };
  },
  // cargo: "test result: ok. 31 passed; 0 failed; ..." (one per test binary)
  t => {
    const rs = [...t.matchAll(/^test result: (ok|FAILED)\. (\d+) passed; (\d+) failed;/gm)];
    if (!rs.length) return null;
    const p = rs.reduce((n, m) => n + num(m[2]), 0), f = rs.reduce((n, m) => n + num(m[3]), 0);
    if (!f) return { text: passing(p), ok: true };
    const names = [...t.matchAll(/^test (\S+) \.\.\. FAILED$/gm)].map(x => x[1]);
    return { text: failing(f, p + f, names), ok: false };
  },
  // go test: "--- FAIL: TestLogin", "ok  	example.com/pkg	0.3s", "FAIL	example.com/pkg"
  t => {
    const fails = [...t.matchAll(/^\s*--- FAIL: (\S+)/gm)].map(x => x[1]);
    const oks = [...t.matchAll(/^ok\s+\S+\s+(?:[\d.]+s|\(cached\))/gm)].length;
    const failedPkgs = [...t.matchAll(/^FAIL\s+\S+\s+[\d.]+s/gm)].length;
    if (!fails.length && !oks && !failedPkgs) return null;
    if (!fails.length && !failedPkgs) return { text: `Tests pass in ${oks} package${oks === 1 ? '' : 's'}`, ok: true };
    const n = fails.length || failedPkgs;
    return { text: `${n} ${fails.length ? `test${n === 1 ? '' : 's'}` : `package${n === 1 ? '' : 's'}`} fail${n === 1 ? 's' : ''}${fails[0] ? `: ${clean(fails[0], NAME_SHOWN)}${n > 1 ? `, and ${n - 1} more` : ''}` : ''}`, ok: false };
  },
  // XCTest: "Executed 48 tests, with 0 failures (0 unexpected) in 2.1 (2.2) seconds"
  t => {
    const m = last(t, /Executed (\d+) tests?, with (\d+) failures?/g);
    if (!m) return null;
    const total = num(m[1]), f = num(m[2]);
    if (!f) return { text: passing(total), ok: true };
    const names = [...t.matchAll(/Test Case '-\[\S+ (\w+)\]' failed/g)].map(x => x[1]);
    return { text: failing(f, total, names), ok: false };
  },
  // Swift Testing: "Test run with 12 tests passed after 0.5 seconds." / "... failed after ... with 2 issues."
  t => {
    const m = last(t, /Test run with (\d+) tests?(?: in \d+ suites?)? (passed|failed) after [\d.]+ seconds(?: with (\d+) issues?)?/g);
    if (!m) return null;
    if (m[2] === 'passed') return { text: passing(num(m[1])), ok: true };
    const names = [...t.matchAll(/Test (\w+)\(\) (?:recorded an issue|failed)/g)].map(x => x[1]);
    return { text: `Tests fail${m[3] ? ` with ${m[3]} issue${m[3] === '1' ? '' : 's'}` : ''}${names[0] ? `: ${clean(names[0], NAME_SHOWN)}` : ''}`, ok: false };
  },
  // tsc: "Found 3 errors in 2 files." and the first "api.ts(12,5): error TS2304: ..." or "api.ts:12:5 - error TS2304: ..."
  t => {
    const found = last(t, /^Found (\d+) errors?\b/gm);
    const first = /^(\S+?)(?:\(\d+,\d+\)|:\d+:\d+)\s*[-:]\s*error TS\d+:\s*(.+)$/m.exec(t);
    if (!found && !first) return null;
    const n = found ? num(found[1]) : 1;
    return { text: `Type check failed${first ? ` in ${path.basename(first[1])}` : ''}: ${n} error${n === 1 ? '' : 's'}${first ? `, first: ${clean(first[2], ERROR_SHOWN)}` : ''}`, ok: false };
  },
  // xcodebuild's own verdict, and the first compiler error behind a failed one.
  (t, code) => {
    const won = last(t, /\*\* (BUILD|ARCHIVE|TEST) (SUCCEEDED|FAILED) \*\*/g);
    const err = code !== 0 ? compileError(t) : null;
    if (!won && !err) return null;
    const what = won?.[1] === 'ARCHIVE' ? 'Archive' : won?.[1] === 'TEST' ? 'Tests' : 'Build';
    if (won && won[2] === 'SUCCEEDED' && code === 0) return { text: what === 'Tests' ? 'Tests pass' : `${what} worked`, ok: true };
    return { text: `${what === 'Tests' ? 'Tests failed' : `${what} failed`}${err ? ` in ${err.file}: ${clean(err.msg, ERROR_SHOWN)}` : ''}`, ok: false };
  },
];

// The sentence for one run's output, or null when no parser knows it. code: the run's exit code.
export function outcomeOf(output, code = null) {
  if (typeof output !== 'string' || !output) return null;
  const t = output.slice(-OUTPUT_READ).replace(ESC, '').replace(/\r/g, '');
  for (const p of PARSERS) {
    const r = p(t, code);
    if (r) return r;
  }
  return null;
}

// The first sentence of something an agent wrote, if it's one line a person can read at a
// glance: under max characters, ending in a period (or ! or ?). Markdown marks go.
export function firstSentence(text, max = 140) {
  // Its first line: a list or a second paragraph after it is more than a glance.
  const first = String(text || '').replace(/```[\s\S]*?```/g, '\n').split('\n').map(x => x.trim()).find(Boolean) || '';
  const plain = first.replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim();
  const m = /^(.+?[.!?])(?:\s|$)/.exec(plain);
  if (!m || m[1].length >= max || m[1].length < 3) return null;
  return m[1];
}
