// dibs doors: the guard recognizing commands that can't be undone, instead of trusting the agent to
// say so. An agent decides for itself whether a question is a one-way door, and one that wrongly
// calls a deploy reversible never asks. With doors on (`dibs doors on`; off by default, since Claude
// Code and Codex have permission systems of their own), the guard hook turns away a force push over
// main, a production deploy, a TestFlight upload, a publish, a recursive delete of a home-level
// folder, a DROP TABLE and the like, unless the person said yes to that door:
//   - once: the agent asks `dibs question ... --about <kind>` (a door's kind makes it one-way and
//     only the person's answer counts), and the person's yes lets one such command through, in that
//     project, within ONCE_FOR
//   - standing: `dibs doors allow <kind>` by the person, for routine doors that shouldn't nag
// Every door a command goes through under a yes is logged, with the yes it went through under.
//
// The hook loads this only when doors are on and the command looks like one (DOOR_HINT in
// src/guard.mjs), so with doors off it costs nothing. Anything it can't read (a $VARIABLE, a quote
// it can't close) is let through: words inside quotes and heredocs are data, and a false alarm
// costs the person's attention. Only agents' calls are checked (AGENT_ENV): the person's own
// terminal never is.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commands, expand, projectKey } from './files.mjs';
import { guarded, DEFAULT_INTO } from './reviewgate.mjs';
import { repoOf, noteDoor } from './trailnote.mjs';

// The same folder as config.mjs's HOME, worked out here because the hook loads no other module.
const DIBS_HOME = process.env.DIBS_HOME || path.join(os.homedir(), '.dibs');
export const DOORS = path.join(DIBS_HOME, 'doors.json');
// One file per once-only yes that has been used, made with O_EXCL: two commands racing for one yes
// can't both get it, and the hook takes no lock.
export const USED = path.join(DIBS_HOME, 'doors-used');
const EVENTS = path.join(DIBS_HOME, 'events.jsonl');
// A yes to a question covers the command the agent asked about, which it runs as soon as it hears.
// An hour leaves room for a build to finish first, and isn't a yes to whatever comes next week.
export const ONCE_FOR = 60 * 6e4;

// Set in an agent's environment: the same list as AGENT_ENV in src/owner.mjs (test/doors-guard
// checks they agree), copied because owner.mjs loads half of dibs and the hook loads only this.
export const AGENT_ENV = ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'AI_AGENT',
  'CODEX_SANDBOX', 'CODEX_THREAD_ID', 'CURSOR_AGENT', 'GEMINI_CLI', 'OPENCODE'];

// Each kind: what it is, what can't be undone (for the question's --one-way), and the question.
export const KINDS = {
  'force-push': { is: 'force pushes over main, master or a protected branch', cant: "a force push replaces the branch on the remote, and commits only the remote had are gone", ask: 'Force-push over this branch on the remote now?' },
  'remote-delete': { is: 'deleting a branch, tag or repository on a remote', cant: 'a deleted remote branch, tag or repository is gone for everyone who had not fetched it', ask: 'Delete this from the remote now?' },
  deploy: { is: 'production deploys', cant: 'a production deploy reaches real users the moment it lands', ask: 'Deploy to production now?' },
  testflight: { is: 'uploads to TestFlight and App Store Connect', cant: 'an uploaded build number is used up for good and reaches testers', ask: 'Upload this build to TestFlight now?' },
  appstore: { is: 'submissions to App Store review and releases to the App Store', cant: 'a submission goes to Apple, and a release reaches every user', ask: 'Submit this to the App Store now?' },
  publish: { is: 'publishing a package or a GitHub release', cant: 'a published version number can never be reused, and people install it at once', ask: 'Publish this version now?' },
  delete: { is: 'recursive deletes of /, a top-level folder, your home folder or a folder directly in it', cant: 'rm -r skips the Trash: what it deletes is gone', ask: 'Delete this folder for good now?' },
  database: { is: 'dropping or truncating a database, schema or table, and destructive Neon, Supabase, Turso and Cloudflare data commands', cant: 'dropped or deleted data is gone unless a backup holds it', ask: 'Drop or delete this data now?' },
  purchase: { is: 'purchases through known CLIs (domains, live Stripe charges)', cant: 'money spent stays spent', ask: 'Make this purchase now?' },
};

const base = s => String(s || '').slice(String(s || '').lastIndexOf('/') + 1);
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
// Package runners whose first word is the tool: pnpm wrangler deploy, bunx vercel --prod.
const PM = new Set(['npm', 'pnpm', 'yarn', 'bun', 'npx', 'bunx']);
const TOOLS = new Set(['wrangler', 'vercel', 'fly', 'flyctl', 'firebase', 'netlify', 'ntl', 'supabase', 'neon', 'neonctl', 'twine', 'eas', 'stripe']);
// Words before the command that only run it, for the command a dibs run starts.
const LEAD = new Set(['env', 'sudo', 'nice', 'nohup', 'caffeinate', 'time', 'command', 'exec', 'npx', 'bunx']);
// Flags of these tools that take a value, so the value isn't read as a subcommand.
const VALUED = new Set(['-c', '--config', '-e', '--env', '--cwd', '-a', '--app', '--project', '-P', '--scope', '-t', '--token', '-C',
  '--account', '--profile', '--output', '-o', '--org', '--project-ref', '--db-url', '--region', '-r', '--branch', '--target']);
const words = a => {
  const out = [];
  for (let i = 0; i < a.length; i++) {
    const w = a[i];
    if (w == null) { out.push(null); continue; }
    if (VALUED.has(w)) { i++; continue; }
    if (!w.startsWith('-')) out.push(w);
  }
  return out;
};
// --env production, --env=production, -e production: the value, or undefined.
const flag = (a, ...names) => {
  for (let i = 0; i < a.length; i++) {
    if (names.includes(a[i])) return a[i + 1] ?? null;
    const n = names.find(x => x.startsWith('--') && a[i]?.startsWith(`${x}=`));
    if (n) return a[i].slice(n.length + 1);
  }
  return undefined;
};
const PROD = /^prod(uction)?$/i;
const MAINLINE = new Set(['main', 'master', 'production']);
// A plist that sends the exported build to App Store Connect instead of leaving it on disk.
const UPLOADS = /<key>destination<\/key>\s*<string>upload<\/string>/;
// SQL that throws data away. Only read in a SQL client's own argument (psql -c), never in other quotes.
const DROPS = /\b(drop\s+(database|schema|table)|truncate\s+(table\s+)?["`\w])/i;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|::1|\[::1\]|\/.*)?$/;

// The doors one command (its words, the program first) goes through: [{ kind, what }].
// ctx: { dir, src, assigns } for the folder it runs in, the whole Bash line and the VAR=value words before it.
export function doorsOf(t, ctx) {
  let prog = base(t[0]);
  let a = t.slice(1);
  if (prog === 'xcrun') { prog = base(a[0]); a = a.slice(1); }
  if (PM.has(prog) && ['exec', 'dlx', 'x'].includes(a[0])) a = a.slice(1);
  if (PM.has(prog) && TOOLS.has(a[0])) { prog = a[0]; a = a.slice(1); }
  if (/^python(3(\.\d+)*)?$/.test(prog) && a[0] === '-m') { prog = a[1]; a = a.slice(2); }
  const w = words(a);
  const has = (...f) => f.some(x => a.includes(x));
  const one = (kind, what) => [{ kind, what }];
  if (!prog) return [];
  if (prog === 'git') return gitDoors(a, ctx);
  if (prog === 'dibs' || prog === 'dibs.mjs') return dibsDoors(a, ctx);
  if (has('--help', '--dry-run')) return [];
  if (prog === 'wrangler') {
    const env = flag(a, '--env', '-e');
    const prodEnv = env === undefined || PROD.test(env || '');
    if (['deploy', 'publish'].includes(w[0]) && prodEnv) return one('deploy', `a production deploy (wrangler ${w[0]})`);
    if (w[0] === 'versions' && w[1] === 'deploy' && prodEnv) return one('deploy', 'a production deploy (wrangler versions deploy)');
    if (w[0] === 'pages' && ['deploy', 'publish'].includes(w[1])) {
      const br = flag(a, '--branch');
      return br === undefined || MAINLINE.has(br) ? one('deploy', 'a production deploy (wrangler pages deploy)') : [];
    }
    if (w[0] === 'd1' && w[1] === 'execute' && has('--remote') && DROPS.test(flag(a, '--command') || '')) return one('database', 'dropping data in a D1 database');
    if ((w[0] === 'd1' && w[1] === 'delete') || (w[0] === 'r2' && w[1] === 'bucket' && w[2] === 'delete') || (w[0] === 'kv' && w[1] === 'namespace' && w[2] === 'delete'))
      return one('database', `deleting a Cloudflare ${w[0] === 'd1' ? 'D1 database' : w[0] === 'r2' ? 'R2 bucket' : 'KV namespace'}`);
    return [];
  }
  if (prog === 'vercel') {
    if (w[0] === 'domains' && ['buy', 'purchase'].includes(w[1])) return one('purchase', 'buying a domain (vercel domains buy)');
    if (w[0] === 'promote' || has('--prod', '--production') || flag(a, '--target') === 'production') return one('deploy', 'a production deploy (vercel --prod)');
    return [];
  }
  if ((prog === 'fly' || prog === 'flyctl') && w[0] === 'deploy' && !has('--build-only')) return one('deploy', `a production deploy (${prog} deploy)`);
  if (prog === 'firebase' && w[0] === 'deploy') return one('deploy', 'a production deploy (firebase deploy)');
  if ((prog === 'netlify' || prog === 'ntl') && w[0] === 'deploy' && has('--prod', '--prod-if-unlocked', '--prodIfUnlocked')) return one('deploy', 'a production deploy (netlify deploy --prod)');
  if (prog === 'altool' && a.some(x => /^--upload-(app|package)$/.test(x || ''))) return one('testflight', 'an upload to App Store Connect (altool)');
  if (prog === 'xcodebuild' && a.includes('-exportArchive') && exportsUpload(a, ctx)) return one('testflight', 'an upload to App Store Connect (xcodebuild -exportArchive)');
  if (prog === 'asc') {
    if (w[0] === 'builds' && w[1] === 'upload') return one('testflight', 'an upload to App Store Connect (asc builds upload)');
    if (w[0] === 'publish' && w[1] === 'testflight') return one('testflight', 'an upload to TestFlight (asc publish testflight)');
    if (w[0] === 'publish' && w[1] === 'appstore') return has('--submit') ? one('appstore', 'a submission to App Store review (asc publish appstore --submit)') : one('testflight', 'an upload to App Store Connect (asc publish appstore)');
    if (w[0] === 'review' && ['submit', 'submissions-submit'].includes(w[1])) return one('appstore', 'a submission to App Store review (asc review submit)');
    if (w[0] === 'versions' && w[1] === 'release') return one('appstore', 'releasing a version on the App Store (asc versions release)');
    return [];
  }
  if (prog === 'fastlane') {
    if (w.some(x => ['pilot', 'upload_to_testflight', 'testflight'].includes(x))) return one('testflight', 'an upload to TestFlight (fastlane pilot)');
    if (w.some(x => ['deliver', 'upload_to_app_store', 'appstore'].includes(x))) return one('appstore', 'a submission to the App Store (fastlane deliver)');
    return [];
  }
  if (prog === 'eas' && w[0] === 'submit') return one('testflight', 'a submission to the app stores (eas submit)');
  if (['npm', 'pnpm', 'bun', 'yarn'].includes(prog) && (w[0] === 'publish' || (prog === 'yarn' && w[0] === 'npm' && w[1] === 'publish'))) return one('publish', `publishing a package (${prog} publish)`);
  if (prog === 'cargo' && w[0] === 'publish' && !has('-n')) return one('publish', 'publishing a crate (cargo publish)');
  if (prog === 'twine' && w[0] === 'upload') return one('publish', 'publishing a package to PyPI (twine upload)');
  if ((prog === 'poetry' || prog === 'uv') && w[0] === 'publish') return one('publish', `publishing a package (${prog} publish)`);
  if (prog === 'gem' && w[0] === 'push') return one('publish', 'publishing a gem (gem push)');
  if (prog === 'gh') {
    if (w[0] === 'release' && w[1] === 'create' && !has('--draft', '-d')) return one('publish', 'publishing a GitHub release (gh release create)');
    if (w[0] === 'repo' && w[1] === 'delete') return one('remote-delete', 'deleting a GitHub repository (gh repo delete)');
    return [];
  }
  if (prog === 'rm') return rmDoors(a, ctx);
  if (['psql', 'mysql', 'mariadb'].includes(prog)) return sqlDoors(prog, a);
  if (prog === 'neon' || prog === 'neonctl') {
    const res = w[0]?.replace(/s$/, '');
    if (['project', 'branche', 'branch', 'database', 'role'].includes(res) && w[1] === 'delete') return one('database', `deleting a Neon ${res === 'branche' ? 'branch' : res} (${prog} ${w[0]} delete)`);
    if (['branche', 'branch'].includes(res) && ['reset', 'restore'].includes(w[1])) return one('database', `overwriting a Neon branch (${prog} branches ${w[1]})`);
    return [];
  }
  if (prog === 'supabase') {
    if (['projects', 'branches'].includes(w[0]) && w[1] === 'delete') return one('database', `deleting a Supabase ${w[0].slice(0, -1)} (supabase ${w[0]} delete)`);
    if (w[0] === 'db' && w[1] === 'reset' && (has('--linked') || flag(a, '--db-url') !== undefined)) return one('database', 'resetting a remote Supabase database (supabase db reset --linked)');
    if (w[0] === 'storage' && w[1] === 'rm') return one('database', 'deleting Supabase storage objects (supabase storage rm)');
    return [];
  }
  if (prog === 'turso' && w[0] === 'db' && w[1] === 'destroy') return one('database', 'deleting a Turso database (turso db destroy)');
  if (prog === 'gcloud' && w[0] === 'domains' && w[1] === 'registrations' && w[2] === 'register') return one('purchase', 'buying a domain (gcloud domains registrations register)');
  if (prog === 'aws' && w[0] === 'route53domains' && w[1] === 'register-domain') return one('purchase', 'buying a domain (aws route53domains register-domain)');
  if (prog === 'stripe' && has('--live') && w.some(x => ['create', 'confirm', 'capture', 'pay'].includes(x))) return one('purchase', 'a live Stripe charge or payment');
  return [];
}

// xcodebuild -exportArchive with an options plist whose destination is upload.
function exportsUpload(a, ctx) {
  const plist = a[a.indexOf('-exportOptionsPlist') + 1];
  if (!plist) return false;
  if (plist.startsWith('/dev/')) return UPLOADS.test(ctx.src);   // a heredoc fed on stdin
  try { return UPLOADS.test(fs.readFileSync(path.resolve(ctx.dir || '/', expand(plist)), 'utf8')); } catch { return false; }
}

const GIT_VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);
const PUSH_VALUED = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
function gitDoors(a, ctx) {
  let i = 0, dir = ctx.dir;
  for (; i < a.length; i++) {
    const x = a[i];
    if (x == null) return [];
    if (x === '-C') { const p = a[++i]; if (p == null) return []; dir = dir && path.resolve(dir, expand(p)); continue; }
    if (GIT_VALUED.has(x)) { i++; continue; }
    if (!x.startsWith('-')) break;
  }
  if (a[i] !== 'push') return [];
  const rest = a.slice(i + 1);
  let force = false, del = false, all = false;
  const pos = [];
  for (let k = 0; k < rest.length; k++) {
    const x = rest[k];
    if (x == null) return [];
    if (x === '--') { pos.push(...rest.slice(k + 1)); break; }
    if (x === '--dry-run' || x === '--help' || x === '-h') return [];
    if (x === '--force' || x.startsWith('--force-with-lease') || x === '--force-if-includes') { force = true; continue; }
    if (x === '--delete') { del = true; continue; }
    if (x === '--mirror') { force = true; all = true; continue; }
    if (x === '--all' || x === '--branches') { all = true; continue; }
    if (PUSH_VALUED.has(x)) { k++; continue; }
    if (/^-[a-zA-Z0-9]+$/.test(x)) {   // short flags, maybe several in one: -fu
      if (x.includes('n')) return [];
      if (x.includes('f')) force = true;
      if (x.includes('d')) del = true;
      continue;
    }
    if (x.startsWith('-')) continue;
    pos.push(x);
  }
  if (pos.some(x => x == null)) return [];
  const specs = pos.slice(1);
  if (del) return specs.length ? [{ kind: 'remote-delete', what: `deleting ${specs.join(', ')} on ${pos[0]} (git push --delete)` }] : [];
  const gone = specs.filter(s => /^:[^:]/.test(s));
  if (gone.length) return [{ kind: 'remote-delete', what: `deleting ${gone.map(s => s.slice(1)).join(', ')} on ${pos[0]} (git push ${gone[0]})` }];
  const branch = dir ? repoOf(dir)?.branch || null : null;
  const protectedOnes = new Set([...DEFAULT_INTO, ...((dir && guarded(dir)) || [])]);
  if (all && force) return [{ kind: 'force-push', what: `a force push of every branch (git push ${rest.includes('--mirror') ? '--mirror' : '--all --force'})` }];
  const targets = specs.length ? specs : [force ? 'HEAD' : null].filter(Boolean);
  for (const s of targets) {
    const forced = force || s.startsWith('+');
    const x = s.replace(/^\+/, '');
    let dst = x.includes(':') ? x.split(':')[1] : x;
    if (dst === 'HEAD') dst = branch;
    dst = (dst || '').replace(/^refs\/heads\//, '');
    if (forced && protectedOnes.has(dst)) return [{ kind: 'force-push', what: `a force push over ${dst} (git push ${force ? '--force' : s})` }];
  }
  return [];
}

// dibs run <res> ... -- <command>: the command it runs, and a deploy run told it's for production.
function dibsDoors(a, ctx) {
  const dd = a.indexOf('--');
  if (dd < 0) return [];
  let inner = a.slice(dd + 1);
  while (inner[0] != null && (ASSIGN.test(inner[0]) || LEAD.has(base(inner[0])))) {
    inner = inner.slice(1);
    while (inner[0]?.startsWith('-')) inner = inner.slice(1);
  }
  if (inner[0] == null) return [];
  const found = doorsOf(inner, ctx);
  if (found.length) return found;
  const own = a.slice(0, dd);
  const res = own[0] === 'run' ? own.slice(1).filter(x => x && !x.startsWith('-')).flatMap(x => x.split(',')) : [];
  if (!res.includes('deploy')) return [];
  const told = [...inner, ...(ctx.assigns || [])].some(x => x != null && (PROD.test(x) || /^--?(env|environment|target|stage)=prod(uction)?$/i.test(x) || /^[A-Za-z_]\w*=prod(uction)?$/i.test(x)))
    || ['--env', '--environment', '--target', '--stage', '-e'].some(f => PROD.test(flag(inner, f) || ''));
  return told ? [{ kind: 'deploy', what: 'a production deploy (dibs run deploy for production)' }] : [];
}

// A home-level folder, the home folder itself, /, or a top-level folder: what one rm -r takes with it.
// System temp folders are where scratch lives, and are left alone.
const TEMP_TOP = new Set(['tmp', 'var', 'private']);
// A path with / between folders and no drive letter: on Windows a path with backslashes split on /
// was one part, so every recursive delete read as one of a top-level folder.
const posixy = p => p.replace(/\\/g, '/').replace(/^[A-Za-z]:(?=\/)/, '');
function sweeping(abs) {
  abs = posixy(abs);
  const home = posixy(os.homedir());
  if (abs === home || path.posix.dirname(abs) === home) return true;
  const parts = abs.split('/').filter(Boolean);
  return parts.length <= 1 || (parts.length === 2 && !TEMP_TOP.has(parts[0]));
}
function rmDoors(a, ctx) {
  let recursive = false;
  const targets = [];
  for (let k = 0; k < a.length; k++) {
    const x = a[k];
    if (x === '--') { targets.push(...a.slice(k + 1)); break; }
    if (x == null) { targets.push(null); continue; }
    if (x === '--recursive' || /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(x)) { recursive = true; continue; }
    if (!x.startsWith('-')) targets.push(x);
  }
  if (!recursive) return [];
  for (const p of targets) {
    if (p == null) continue;   // a $VARIABLE: src/files.mjs tmpGuard looks at those
    const e = expand(p);
    if (!path.isAbsolute(e) && !ctx.dir) continue;
    const abs = posixy(path.resolve(ctx.dir || '/', e)).replace(/\/\*$/, '/x');   // dir/* takes everything in dir
    if (sweeping(abs)) return [{ kind: 'delete', what: `a recursive delete of ${p}` }];
  }
  return [];
}

// psql -c "DROP TABLE ..." against a server that isn't this machine's.
function sqlDoors(prog, a) {
  const sql = prog === 'psql' ? flag(a, '-c', '--command') : flag(a, '-e', '--execute');
  if (!sql || !DROPS.test(sql)) return [];
  const host = flag(a, '-h', '--host');
  const url = a.find(x => x == null || /^(postgres(ql)?|mysql):\/\//.test(x));
  const urlHost = url === undefined ? undefined : url === null ? null : url.replace(/^[a-z]+:\/\/([^@/]*@)?/, '').split(/[/:?]/)[0];
  // No host and no URL: the local socket. A URL in a $VARIABLE is the usual way to reach a real one.
  const remote = (host != null && !LOCAL_HOST.test(host)) || urlHost === null || (urlHost != null && !LOCAL_HOST.test(urlHost));
  return remote ? [{ kind: 'database', what: `dropping data through ${prog} (${sql.match(DROPS)[0].replace(/\s+/g, ' ').toUpperCase()})` }] : [];
}

// Every door in a Bash command, with the folder each runs in. split: src/guard.mjs's shell reader.
export function doorsIn(cmd, split, cwd) {
  const segs = typeof cmd === 'string' && split(cmd);
  if (!segs) return [];
  const out = [];
  for (const { seg, name, args, dir } of commands(segs, cwd)) {
    if (!name) continue;
    const t = [name, ...args.map(w => (w.opaque ? null : w.text))];
    const assigns = seg.filter(w => !w.redir && !w.opaque && ASSIGN.test(w.text)).map(w => w.text);
    const line = seg.filter(w => !w.redir).map(w => w.text).join(' ');
    for (const d of doorsOf(t, { dir: dir || cwd, src: cmd, assigns })) out.push({ ...d, dir: dir || cwd, line });
  }
  return out;
}

// The project a folder belongs to, as dibs question records it (from its real path: /tmp is /private/tmp).
const projectOf = dir => { try { return projectKey(fs.realpathSync.native(dir)); } catch { return projectKey(dir); } };
const readYeses = () => { try { return JSON.parse(fs.readFileSync(DOORS, 'utf8')).yeses || []; } catch { return []; } };
const usedFile = id => path.join(USED, String(id).replace(/[^\w-]/g, ''));
const used = y => y.once && fs.existsSync(usedFile(y.id));
const lower = s => String(s || '').toLowerCase();
// Whether a yes covers this door: its kind, its project (or every project), its words, its time.
export function covers(y, d, project, t = Date.now()) {
  return y.kind === d.kind && (!y.project || y.project === project) && !(y.until && t > y.until)
    && (y.match || []).every(m => lower(d.line).split(/\s+/).includes(lower(m)));
}
const kindOn = (cfg, kind) => !(cfg?.doors?.off || []).includes(kind);
export const doorsOn = cfg => cfg?.doors?.on === true;

// The hook's answer for a Bash call with doors on: a deny for a door nobody said yes to, or null.
// A command that goes through under a yes uses it up (a once-only one) and goes on the record.
// vendor: the agent tool whose format the call came in (src/guard.mjs vendorOf). Codex's, Gemini CLI's,
// Cursor's and OpenCode's formats are an agent's call by themselves; Claude Code's hooks carry its variables.
export function gate(input, split, cfg, { env = process.env, vendor = 'claude' } = {}) {
  if (vendor === 'claude' && !AGENT_ENV.some(k => env[k])) return null;
  const cwd = typeof input.cwd === 'string' ? input.cwd : null;
  const found = doorsIn(input.tool_input?.command, split, cwd).filter(d => kindOn(cfg, d.kind));
  if (!found.length) return null;
  const yeses = readYeses();
  const t = Date.now();
  const picks = found.map(d => {
    const project = projectOf(d.dir || cwd || '/');
    return { d, project, y: yeses.filter(y => covers(y, d, project, t) && !used(y)).sort((a, b) => !!b.once - !!a.once)[0] || null };
  });
  const missing = picks.find(p => !p.y);
  // A once-only yes is used when its command is let through; another door on the line without one keeps it.
  if (!missing) for (const p of picks) {
    if (!p.y.once) continue;
    try { fs.mkdirSync(USED, { recursive: true }); fs.writeFileSync(usedFile(p.y.id), String(t), { flag: 'wx' }); }
    catch { return refuse(input, { ...p, y: null }, t); }
  }
  if (missing) return refuse(input, missing, t);
  for (const p of picks) {
    record({ act: 'door', door: p.d.kind, what: p.d.what, yes: p.y.id, yesBy: p.y.by, once: !!p.y.once, project: p.project, session: input.session_id || null }, t);
    try { noteDoor(input, { door: p.d.kind, what: p.d.what, yes: p.y.id, yesBy: p.y.by, dir: p.d.dir }); } catch {}
  }
  return null;
}

// One line in the event log, as src/events.mjs writes them: never the command's text.
function record(e, t) {
  try { fs.appendFileSync(EVENTS, JSON.stringify({ at: t, kind: 'override', by: 'an agent', byAgent: true, ...e }) + '\n'); } catch {}
}

function refuse(input, { d, project }, t) {
  record({ act: 'door refused', door: d.kind, what: d.what, project, session: input.session_id || null }, t);
  const k = KINDS[d.kind];
  const why = `dibs: this command is ${d.what}, and that can't be undone, so the person's yes comes first (dibs doors is on). `
    + "Only the person's own answer counts: not yours, another agent's, a standing rule's or a past decision. Ask, and wait for the answer:\n"
    + `  dibs question "${k.ask}" --options yes,no --recommend yes -m "<why now, in plain words>" --one-way "${k.cant}" --about ${d.kind} --wait\n`
    + `Their yes lets one such command through in this project in the next ${ONCE_FOR / 6e4} minutes. If they say no, don't run it, and don't look for another way to do the same thing.`;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } };
}

// ----- dibs doors: the person's switch, kinds and standing yeses (loaded by the CLI, never the hook) -----

// Exit code for what only the person may do (as dibs secret's refusals).
const REFUSED = 78;
// A yes as the person writes one: yes, ok, go ahead, ship it. Anything else is no.
const YES = /^\s*(yes|y|yep|yeah|ok|okay|sure|approved?|allow|go( ahead)?|do it|ship it)\b/i;
// Enough for every routine door a person keeps; a loop that makes more is a bug.
const MOST = 200;
const LOCK_WAIT = 15e3;

async function deps() {
  const [{ actor, logChange }, { underLock, commit }, util, config] = await Promise.all([
    import('./owner.mjs'), import('./lock.mjs'), import('./util.mjs'), import('./config.mjs')]);
  return { actor, logChange, underLock, commit, ...util, paths: config.paths, loadConfig: config.loadConfig };
}

async function locked(fn) {
  const { underLock, commit, die, fakeFull } = await deps();
  const r = underLock(`${DOORS.slice(0, -5)}.lock`, h => {
    let s = {};
    try { s = JSON.parse(fs.readFileSync(DOORS, 'utf8')); } catch {}
    s.seq ||= 0; s.yeses ||= [];
    const before = JSON.stringify(s);
    const t = Date.now();
    // Spent and expired yeses go, with their used-files.
    const done = s.yeses.filter(y => (y.until && t > y.until) || used(y));
    for (const y of done) try { fs.rmSync(usedFile(y.id), { force: true }); } catch {}
    s.yeses = s.yeses.filter(y => !done.includes(y));
    const out = fn(s);
    if (JSON.stringify(s) !== before) commit(h, DOORS, JSON.stringify(s, null, 1), { fake: () => fakeFull('state') });
    return out;
  }, { wait: LOCK_WAIT, files: [DOORS] });
  if (!r) die(`doors.lock is held by a dibs that's still running, and stayed held for ${LOCK_WAIT / 1000}s. Nothing was changed: run the same command again.`, 75);
  return r.out;
}

// The door kind a question is about, when doors are on and that kind is checked: its answer must be
// the person's, and their yes lets one such command through.
export const doorOf = (cfg, about) => (doorsOn(cfg) && KINDS[about] && kindOn(cfg, about) ? about : null);

// The person answered a door's question: a yes becomes a once-only yes for that door in that project.
// Returns what it covers, for the answer's line, or null for anything but yes.
export async function yesFromAnswer(q) {
  if (!q.door || !YES.test(String(q.answer || ''))) return null;
  const { actor } = await deps();
  const who = actor();
  if (who.agent) return null;
  const t = Date.now();
  const y = await locked(s => {
    const y = { id: `y${++s.seq}`, kind: q.door, project: q.project || null, once: true, until: t + ONCE_FOR, by: who.name, question: q.id, at: t };
    s.yeses.push(y);
    return y;
  });
  record({ act: 'door yes', door: y.kind, yes: y.id, project: y.project, question: q.id, by: who.name, byAgent: false }, t);
  return `that yes lets one ${y.kind} command through, in ${place(y.project)}, in the next ${ONCE_FOR / 6e4} minutes (${y.id})`;
}

const USAGE = `dibs doors: the guard turns away commands that can't be undone until the person says yes. Off unless the person turns it on
  dibs doors [--json]                      on or off, each kind of door, and the standing yeses
  dibs doors on | off                      turn the check on or off (once the person turns it on, only they can turn it off)
  dibs doors on | off <kind>               check that kind, or stop checking it (off: the person only)
  dibs doors allow <kind> [--repo <dir>] [--match words] [--for 30d] [--once] [-m why]
                                           the person's standing yes: that kind goes through without asking, everywhere
                                           unless --repo; --match: only commands with every one of those words
  dibs doors block <kind|id>               take a kind's standing yeses back (or one, by id): it asks the person again
  dibs doors check "<command>"             which door a command goes through, if any
Kinds: ${Object.keys(KINDS).join(', ')}`;

export async function doors(args) {
  const d = await deps();
  const { die, say, actor, logChange } = d;
  const [verb, ...rest] = args;
  const json = args.includes('--json');
  const raw = () => { try { return JSON.parse(fs.readFileSync(d.paths.config, 'utf8')); } catch { return {}; } };
  const cfg = raw();
  const who = actor();
  const notYours = what => die(`only the person can ${what}: it loosens the check, and you're an agent (${who.name}). Nothing changed (exit 78: refused). Ask them if it should change.`, REFUSED);
  const kindArg = k => (KINDS[k] ? k : die(`${k ? `"${k}" isn't a kind of door` : 'which kind?'}. Kinds: ${Object.keys(KINDS).join(', ')}`));
  const write = doors => {
    const c = raw();
    c.doors = doors;
    fs.mkdirSync(path.dirname(d.paths.config), { recursive: true });
    const tmp = `${d.paths.config}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n');
    fs.renameSync(tmp, d.paths.config);
  };
  const cur = { on: false, off: [], ...(cfg.doors || {}) };
  if (!verb || verb === '--json' || verb === 'list') return show(cfg, json);
  if (verb === 'help' || verb === '--help' || verb === '-h') return console.log(USAGE);
  if (verb === 'check') {
    const { split } = await import('./guard.mjs');
    const found = doorsIn(rest.join(' '), split, process.cwd());
    if (!found.length) { console.log('no door: it goes through as usual'); process.exitCode = 1; return; }
    for (const f of found) console.log(`${f.kind}: ${f.what}${doorsOn(cfg) ? (kindOn(cfg, f.kind) ? '' : ' (not checked: that kind is off)') : ' (dibs doors is off, so nothing is checked)'}`);
    return;
  }
  if (verb === 'on' || verb === 'off') {
    const kind = rest[0] ? kindArg(rest[0]) : null;
    const on = verb === 'on';
    if (kind) {
      if (!on && who.agent) notYours(`stop checking ${kind}`);
      const off = on ? cur.off.filter(k => k !== kind) : [...new Set([...cur.off, kind])];
      write({ ...cur, off });
      logChange(`doors ${verb} ${kind}`, { door: kind });
      return console.log(`${kind} (${KINDS[kind].is}): ${on ? 'checked' : 'not checked'}${cur.on ? '' : '. dibs doors itself is off: dibs doors on'}`);
    }
    if (!on && who.agent && cur.on && !cur.byAgent) notYours('turn dibs doors off');
    write({ ...cur, on, by: who.name, ...(who.agent ? { byAgent: true } : { byAgent: false }), at: Date.now() });
    logChange(`doors ${verb}`, {});
    return console.log(on ? `dibs doors is on: agents' commands that can't be undone (${Object.keys(KINDS).filter(k => kindOn(cfg, k)).join(', ')}) wait for your yes. See them: dibs doors`
      : 'dibs doors is off: the guard no longer checks for commands that can\'t be undone.');
  }
  if (verb === 'allow') {
    const kind = kindArg(rest[0]);
    if (who.agent) notYours(`say yes to ${kind}`);
    const o = { once: false };
    for (let i = 1; i < rest.length; i++) {
      const a = rest[i], next = () => rest[++i] ?? die(`${a} needs a value`);
      if (a === '--repo') o.project = projectOf(path.resolve(expand(next())));
      else if (a === '--here') o.project = projectOf(process.cwd());
      else if (a === '--match') o.match = next().split(/[\s,]+/).filter(Boolean);
      else if (a === '--for') o.until = Date.now() + d.ms(next());
      else if (a === '--once') o.once = true;
      else if (a === '-m' || a === '--msg') o.why = next();
      else die(`unknown ${a.startsWith('-') ? 'flag' : 'word'} ${a}.\n${USAGE}`);
    }
    const y = await locked(s => {
      if (s.yeses.length >= MOST) die(`there are already ${MOST} yeses. Take some back first: dibs doors block <id>`);
      const y = { id: `y${++s.seq}`, kind, project: o.project || null, ...(o.match && { match: o.match }), once: o.once, until: o.until || null, by: who.name, at: Date.now(), ...(o.why && { why: o.why }) };
      s.yeses.push(y);
      return y;
    });
    logChange('doors allow', { door: kind, yes: y.id, project: y.project, once: y.once, until: y.until });
    return console.log(`${y.id}: ${describe(y)}.${cur.on ? '' : ' dibs doors is off, so nothing is checked yet: dibs doors on'}`);
  }
  if (verb === 'block') {
    const w = rest[0] || die(`block what? dibs doors block <kind|id>\n${USAGE}`);
    const isId = /^y\d+$/.test(w);
    if (!isId) kindArg(w);
    const gone = await locked(s => {
      const g = s.yeses.filter(y => (isId ? y.id === w : y.kind === w));
      s.yeses = s.yeses.filter(y => !g.includes(y));
      return g;
    });
    // Blocking a kind also checks it again, if the person had stopped checking it.
    if (!isId && cur.off.includes(w)) write({ ...cur, off: cur.off.filter(k => k !== w) });
    logChange('doors block', { door: isId ? gone[0]?.kind ?? null : w, yeses: gone.map(y => y.id) });
    if (isId && !gone.length) { say(`no yes ${w}. See them: dibs doors`); process.exitCode = 1; return; }
    return console.log(`${gone.length ? `took back ${gone.map(y => y.id).join(', ')}` : 'no standing yes to take back'}${isId ? '' : `: ${w} asks the person every time`}.`);
  }
  die(USAGE);
}

const place = p => (p ? p.replace(os.homedir(), '~') : 'every project');
function describe(y) {
  return `${y.once ? 'one' : 'every'} ${y.kind} command${y.match ? ` with ${y.match.join(' ')} in it` : ''} goes through without asking, in ${place(y.project)}`
    + `${y.until ? `, until ${new Date(y.until).toLocaleString()}` : ''} (yes from ${y.by})`;
}

function show(cfg, json) {
  const yeses = readYeses().filter(y => !(y.until && Date.now() > y.until) && !used(y));
  const kinds = Object.entries(KINDS).map(([kind, k]) => ({ kind, is: k.is, checked: kindOn(cfg, kind) }));
  if (json) return console.log(JSON.stringify({ on: doorsOn(cfg), by: cfg.doors?.by ?? null, kinds, yeses }, null, 1));
  const out = [doorsOn(cfg) ? `dibs doors is on (turned on by ${cfg.doors.by || 'the person'}): an agent's command that can't be undone waits for the person's yes.`
    : "dibs doors is off: the guard doesn't check for commands that can't be undone. Turn it on: dibs doors on"];
  for (const k of kinds) out.push(`  ${k.checked ? 'checked    ' : 'not checked'}  ${k.kind}: ${k.is}`);
  out.push(yeses.length ? 'Standing and unused yeses:' : 'No yeses: every door asks the person. A routine one can go through without asking: dibs doors allow <kind>');
  for (const y of yeses) out.push(`  ${y.id}  ${describe(y)}`);
  console.log(out.join('\n'));
}
