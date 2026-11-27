// Every job dibs starts says, in plain words, what it's doing: -m on dibs run,
// hold and later. The person reads these on the board, the page and the phone,
// and doesn't think in commands, so "npm test" or "zsh -c ..." tells them
// nothing. A run or hold without words a person can follow is refused (exit 2)
// before it gets in line, with the command to send again.
//
// Jobs dibs didn't get words for (state rows and events from before 0.0.191, a
// job an older dibs sent from another machine, a script's dibs run inside an
// outer one) are never refused: they're shown with words made from what's known.
import { named } from './plain.mjs';
import { quoted } from './style.mjs';
import { die } from './util.mjs';

// Fewer words than this can't say what and why: "tests", "build it".
export const MIN_WORDS = 3;
// Half or more of the words being flags, paths, pipes or variables makes it a command, not words.
export const SHELL_SHARE = 0.5;
// The words the refusal suggests, and that a declaration may not be left as.
export const PLACEHOLDER = '...';
export const GOOD = 'run the login tests after fixing the redirect';

// Words that say nothing on their own, left out when asking whether a
// declaration only repeats its command: "run npm test" is "npm test".
const FILLER = new Set(('a an the to of for and or on in at with by from this that these it its my our your some all again now then just '
  + 'run runs ran running rerun execute exec start starts starting launch do does call invoke command cmd script job hold holding use using').split(' '));
const SHELLISH = /[|&;<>$`=\\{}()[\]*]|^-|^\.{0,2}\/|^~|\/\S/;
const norm = w => w.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/(.{3,})s$/, '$1');
const wordsOf = s => String(s).split(/[^A-Za-z0-9]+/).map(norm).filter(Boolean);

// A declaration that restates its command repeats the program and its first
// words ("npm test", "run xcodebuild build"). Only those count: a long script's
// later words would make good words like "deploy the docs site" look like a copy.
export const COMMAND_WORDS = 4;
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
// A hold has no command: null.
function leading(cmd) {
  cmd = cmd || [];
  const argv = SHELLS.has(String(cmd[0] || '').split('/').pop()) && cmd[1] === '-c' ? String(cmd[2] || '').split(/\s+/) : cmd;
  return argv.filter(w => w && !w.startsWith('-')).slice(0, COMMAND_WORDS);
}

// What's wrong with a declaration, or null when it says something. cmd is the
// command's words (an array), res the resources it asks for.
export function declarationProblem(text, cmd = [], res = []) {
  const t = typeof text === 'string' ? text.trim() : '';
  if (!t) return 'it has no -m';
  if (/<[^>]*>/.test(t) || t === PLACEHOLDER) return `-m "${t}" is still the placeholder`;
  const tokens = t.split(/\s+/);
  if (tokens.filter(w => SHELLISH.test(w)).length / tokens.length >= SHELL_SHARE) return `-m "${t}" is shell, not words`;
  const words = tokens.filter(w => /[A-Za-z]/.test(w));
  if (words.length < MIN_WORDS) return `-m "${t}" is ${words.length === 1 ? 'one word' : `${words.length} words`}; it takes at least ${MIN_WORDS}`;
  const theirs = new Set([...leading(cmd).flatMap(wordsOf), ...(res || []).flatMap(wordsOf)]);
  const meant = words.map(norm).filter(w => w && !FILLER.has(w));
  if (!meant.length || meant.every(w => theirs.has(w))) return `-m "${t}" only repeats the ${cmd?.length ? 'command' : 'resource'}`;
  return null;
}

// The command as typed, with -m "..." in place of whatever -m it had, for the agent to send again.
export function retyped(argv) {
  const dd = argv.indexOf('--');
  const head = dd < 0 ? argv : argv.slice(0, dd);
  const kept = head.filter((a, i) => !(a === '-m' || a === '--msg' || head[i - 1] === '-m' || head[i - 1] === '--msg'));
  return `dibs ${quoted(kept)} -m "${PLACEHOLDER}"${dd < 0 ? '' : ` ${quoted(argv.slice(dd))}`}`;
}

export function refusal(problem, argv, verb) {
  return `dibs ${verb} needs -m with plain words saying what this does and why: the person reads them on the board and their phone,`
    + ` and doesn't read commands. ${verb === 'later' ? 'Nothing was scheduled' : 'Nothing ran and nothing got in line'} (exit 2): ${problem}. Send it again with your own words:\n`
    + `  ${retyped(argv)}\n`
    + `Like -m "${GOOD}", not -m "npm test".`;
}

// Words for a job that came without any: what it was doing, by its resources.
// A guard-wrapped run from before 0.0.191 is labelled "guard: <its command>", which is no better.
export function fallback(x, cfg = {}) {
  const res = (x?.res || []).filter(Boolean);
  const doing = res.length ? named(cfg, res[0]).doing : 'A job';
  const hold = x?.kind === 'hold' || x?.type === 'hold';
  const what = hold ? `Holding ${res.length ? named(cfg, res[0]).the : 'a resource'}` : doing;
  return `${what}${x?.from ? `, sent from ${x.from}` : ''}, not described`;
}

// Refuses a run, hold or later without plain words, before anything gets in line.
// Not asked: a thin waiter's turn (--lease: checked when it got in line), and jobs
// another machine or dibs later started, which an older dibs may have sent without
// words. A script's dibs run inside an outer one is let through by the caller.
export function requireDeclaration(o, verb, argv) {
  if (o.lease || process.env.DIBS_REMOTE_JOB || process.env.DIBS_LATER_JOB) return;
  const problem = declarationProblem(o.purpose, o.cmd, o.res);
  if (problem) die(refusal(problem, argv, verb), 2);
}

export const declared = x => typeof x?.purpose === 'string' && !!x.purpose.trim() && !x.purpose.startsWith('guard: ');

// What a job is doing, in words: its own, or ones made from what's known.
export const described = (x, cfg) => (declared(x) ? x.purpose.trim() : fallback(x, cfg));
