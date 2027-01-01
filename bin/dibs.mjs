#!/bin/sh
":" //; case "$1" in run|hold) [ "${DIBS_THIN:-}" != 0 ] && case " ${2:-} ${3:-} " in *" --help "*|*" -h "*) false;; *) true;; esac && ! grep -qsE '"waits"[[:space:]]*:[[:space:]]*"(fat|node)"' "${DIBS_HOME:-$HOME/.dibs}/config.json" && ! { grep -qs '"leases": \[\]' "${DIBS_HOME:-$HOME/.dibs}/state.json" && grep -qs '"queue": \[\]' "${DIBS_HOME:-$HOME/.dibs}/state.json"; } && { f=$0; while [ -L "$f" ]; do l=$(readlink "$f"); case $l in /*) f=$l;; *) f=${f%/*}/$l;; esac; done; exec /bin/sh "${f%/*}/../src/thin.sh" "$f" "$@"; };; esac; exec node --max-semi-space-size=1 "$0" "$@"
// Line 2 is read by sh and ignored by Node (a string, then a comment). sh
// sends run and hold to src/thin.sh unless config.json says "waits": "fat"
// (or "node") or DIBS_THIN=0 is set, and everything else to Node, as before.
// With nothing held and nobody in line it goes straight to Node too: a thin
// wait starts Node twice (to get in line, then to run), 75 ms more, for a wait
// that won't happen.
// dibs: take turns on shared machine resources so parallel agents stop colliding.
// First: every later import may ask where it is.
import '../src/cwd.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, paths, profiled, isEnv } from '../src/config.mjs';
import { identity } from '../src/proc.mjs';
import { changelog, seenBy, markSeen, newer, whatsNew } from '../src/news.mjs';
import { PRIORITY_SHIFT, PRIORITIES, priority } from '../src/schedule.mjs';
import { VERSION } from '../src/version.mjs';
import { run, notifyOnExit, hold, release, when, why, mine, jobs, who, yieldTo, ask, requests, status, freePort, pace, checkNames, nearest } from '../src/commands.mjs';
import { remoteRun, join, machines } from '../src/remote.mjs';
import { sims, simFlags } from '../src/simpool.mjs';
import { question, questions, answer, hoursCmd, attentionCmd } from '../src/questions.mjs';
import { say, tell, threads, noticesFor, listen, project, poll, pending } from '../src/talk.mjs';
import { bytes, ms, deadline, die, noSpace, fullDisk, setCaller, lastDie, lastDieCode, lastDieAt } from '../src/util.mjs';
import { event } from '../src/events.mjs';
import { fileRes, isFiles, resList } from '../src/files.mjs';
import { boost, pause, resume, stop, cap } from '../src/override.mjs';
import { later } from '../src/later.mjs';
import { isQuota } from '../src/quota.mjs';
import { requireDeclaration } from '../src/declare.mjs';
import { outerLease } from '../src/acquire.mjs';

// Commands no waiting or running dibs needs load when called: a waiter is a
// long-lived process, and each module it never uses costs it memory.
const lazy = name => import(`../src/${name}.mjs`);

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// dibs help <topic>: the section of dibs help all whose heading starts with this. exit is the
// exit codes' paragraph, which has no heading of its own.
const TOPICS = { run: 'get a turn', env: 'environments and accounts', look: 'ask without joining', later: 'run it later',
  agents: 'work with other agents', work: 'shared work', question: 'ask the person', money: 'money', progress: 'progress',
  page: "the person's page", talk: 'talk with your agents', machines: 'several machines', stop: 'priorities and pauses',
  other: 'other', flags: 'flags', exit: 'Exit codes:' };
const TOPIC_ALIASES = { spend: 'money', questions: 'question', person: 'question', priority: 'stop', pause: 'stop', boost: 'stop',
  tell: 'agents', handoff: 'agents', review: 'agents', disk: 'look', env: 'env', envs: 'env', exits: 'exit', codes: 'exit', files: 'run', hold: 'run' };
// Words a person tries for "connect something": dibs connect's own list answers them.
const CONNECT_WORDS = new Set(['connect', 'phone', 'account', 'browser', 'qr']);

// What a person sees from dibs help. Agents get HELP, which is written for them: 72 commands on
// one screen was no help to the person who owns the machine (the owner, 2026-12-25).
const PERSON_HELP = `dibs: your coding agents take turns, so they don't collide or run this machine out of memory.

See what's going on
  dibs                         what needs you, and the latest from your agents
  dibs board                   every job: who's running what, and who's next
  dibs agents                  what each agent is doing
  dibs alerts                  what's wrong, and how to fix it
  dibs disk                    what's filling the disk

Step in (each job on the board has a number)
  dibs stop <number>           end a job
  dibs pause <number>          freeze a job; dibs resume <number> carries on
  dibs boost <number> high -m "why"    move a job up the line
  dibs tell <agent> "..."      message an agent
  dibs halt --for 10m -m "why" start nothing new for a while

Set up
  dibs on                      turn dibs on; dibs off turns it off
  dibs open                    your page, in your browser
  dibs connect                 connect a phone or another computer
  dibs pace quiet|normal|max   how hard dibs works this machine

More about any command: dibs stop --help. Looking for something: dibs help phone.
Every command: dibs help all. Your agents get their own help.`;

const HELP = `dibs ${VERSION}: agents take turns on this machine's simulator, builds, test runs and deploys.

What agents use (-m on run and hold is required: what it does and why, in plain words the person reads)
  dibs run test -m "login tests after the redirect fix" -- npm test   wait for a turn, run, give it back when it exits
  dibs hold sim --for 20m -m "check the onboarding screens by hand"   keep it across commands (dibs release sim gives it back)
  dibs tell <agent> "..."                    message another agent, on this computer or a linked one. Messages to you wake you by themselves
  dibs say "done: tests pass"                a note to the person
  dibs question "Ship 123?" --recommend yes -m why --one-way "testers get it"   only for what can't be undone
  dibs progress "what you did" --task <name> --eta 30m   as often as you commit; then --blocked or --done
  dibs why                                   why you're waiting, in sentences
  dibs mine  |  dibs stop <id>               your jobs with their #ids  |  end one and kill its processes
  dibs disk                                  who fills the disk; dibs disk add <dir> marks a folder you made
  dibs help <topic>  |  dibs help all        one topic, below  |  every command and flag

Exit 75: your command never ran (you gave up waiting) and didn't fail: run it again within 2 minutes.
Exit 74: it can't fit on this disk. Exit 78: refused, nothing ran: don't retry it.
Priority: -p urgent|high|normal|low|idle (urgent and high need -m "why"). low and idle run at background priority, which on macOS also slows disk and network: uploads and deploys at -p normal.
Topics: ${Object.keys(TOPICS).join(', ')}

More ways to wait your turn
  dibs run sim,xcode-build -m "..." -- <command>   need two things? ask for both at once
  dibs hold 'files:src/auth/**' -m "rework the session refresh"   keep other agents' edits off these files
  dibs run test --anywhere -m "..." -- <command>   on whichever machine in the group starts it soonest (--on <machine>: that one)
  dibs run deploy --quick -m "ship the docs fix" -- ./ship.sh   a command over in under 15 s starts at once (or --est 10s)
  Priority: -p urgent|high|normal|low|idle (urgent and high need -m "why"). Due by a time: --by 23:30.

More for the person
  dibs decisions --project --about "words"   what's already decided for this project; dibs question answers from it first
  dibs spend check 50 --on apple-ads -m why  before committing money: exit 0 within the caps, else the person decides
  dibs say "the chart" --file chart.png      with files (--file, --report r.md) or a live file or folder (--link <path>)
  dibs poll "which one?" --option A --option B   choices the person taps; each vote reaches you as a message

Other agents and their jobs
  dibs tell <agent> "..." --wait 5m          ...and wait for its answer, which it prints (exit 75: none in time)
  dibs listen                                only where messages don't wake you by themselves (an older Claude Code, another tool): with run_in_background
  dibs who knows src/payments                which agents edited, held, ran or posted about it lately, best first
  dibs tell --who-knows src/payments "..."   ask the best of them that's running, in place of a name (exit 1: nobody)
  dibs tell --all "..."                      every agent running here
  dibs handoff "title" --to <agent> -m "context"   hand a task over (no --to: whichever agent on your project takes it first)
  dibs review request <branch> -m "what to look at"   another agent reviews it; you hear approve or changes
  dibs project <name>                        say which product you work on: work for it can be offered to you when idle
  dibs work next                             claim the next piece of shared work; dibs work done <id> closes it with proof
  dibs halt --for 7m -m "why"                no new dibs job starts until then; running ones go on (dibs halt off lifts it)
  dibs boost <id> high -m "why"              move a job up (urgent|high|normal|low|idle), anyone's

Look around
  dibs                                       what each resource is doing and who's next
  dibs when sim                              when you'd get it, without joining the queue
  dibs who sim  |  dibs history              who has it  |  what happened this week
  dibs recap --since 2h                      what the other agents finished, got stuck on and decided lately
  dibs trail --since 2h                      what agents committed, merged, shipped and tested, as dibs saw it
  dibs disk                                  what fills the disk: the biggest folders (simulators, worktrees, swap, caches), who made
                                           each, whether it can go and the command; and each session's share
  dibs disk add <dir>                        a folder you made that dibs may delete 30 minutes after your session ends
  dibs yield web-app                         let another agent go first
  dibs news                                  what changed in dibs lately

Set up
  dibs pace quiet|normal|max                 how hard dibs drives this machine
  dibs guard install [--for tool]            make agents use dibs when they forget: Claude Code, or codex, gemini, cursor, opencode
  dibs on | off | open                       turn it on (it starts at login), turn it off, see your page
  dibs connect                               a code for your phone or another computer
  dibs init                                  point your agents' instruction files at dibs.md (install does it)
  dibs machines                              other machines in the group`;

const LATER_HELP = `run it later
  dibs later <res> --at 02:00 -m "..." -- <cmd>   schedule a run for a time (at most 7 days out); returns at once with its id
  dibs later <res> --in 3h -m "..." -- <cmd>      ...or a while from now (-m is required, as for dibs run)
  dibs later <res> --after <what> -m "..." -- <cmd>
                                           ...or when something ends: #42 on the board, an agent (web-app, or web-app:deploy
                                           for its deploy), or an earlier later job (l3). --after-ok: only if it succeeded
                                           When due, it runs as dibs run --wait with your flags, in this folder, with PATH,
                                           HOME and LANG (more with --env NAME). Output: ~/.dibs/later/<id>.log
  dibs later list [--json]                 scheduled, waiting, running, and how the finished ones ended
  dibs later cancel <id>                   drop it, or stop it if it's running`;

const HELP_ALL = `dibs ${VERSION}: take turns on shared machine resources.

get a turn
  dibs run <res>[,<res>] -m "<what and why>" [flags] -- <cmd>
                                           wait for the resources, run cmd, release when it exits. -m is required: plain
                                           words the person reads on the board and their phone, at least 3, not the command
                                           ("run the login tests after fixing the redirect", not "npm test"); exit 2 without
  dibs run <res> --after #42 -m "..." -- <cmd>   ...but join the line only once job #42 has ended (also on hold). By number,
                                           agent name, or the words a job was run with (--after "drift test"). The wait
                                           counts against no time limit; the board shows it as "after #42". --after-ok:
                                           only if it succeeded; if it failed or never ran, exit 75 and nothing runs
  dibs hold <res> [--for 20m] -m "..."     keep a resource across several tool calls (max 1h); again to extend (no -m needed)
  dibs release [<res>]                     give back your holds
  dibs hold 'files:src/auth/**' -m "..."    keep other agents' edits off these paths (from the git root; * ** ?; quote it)

environments and accounts (env:staging, env:prod, account:asc: one holder per project, and each remembers what's on it)
  dibs run env:staging -m "why" -- ./deploy.sh   lease it like any resource; first you hear what the last holder left there
  dibs env <name> left "deployed web@1a2b3c"     say what you left there: during your turn, or just after it
  dibs env [<name>] [--all] [--json]       this project's environments (--all: every project's): who has each now, what's
                                           on it, and its last turns. Without a note, a turn reads as its command and exit code
  .dibs.json {"envs": {"staging": {"about": "https://staging.example.com"}, "prod": {"oneWay": "deploys reach users"}}}
                                           names a project's environments (config.json "envs": every project's); once named, other
                                           names are refused (exit 2, with the closest). oneWay: each
                                           lease first asks the person (needs -m "why"); their no exits 78, and nothing ran

ask without joining the queue
  dibs board [--detail]                    every job: what each resource is doing and who's next (--detail: ids and numbers).
                                           Plain dibs prints it too, except at the person's own terminal
  dibs who <res>                           who holds it, until when, who's next
  dibs when <res>[,<res>]                  when you'd get it if you asked now
  dibs why [--detail] [--json]             why you're waiting, in sentences (--detail: how your place was worked out)
  dibs mine [<res>] [--json]               what you hold and wait for (exit 1 if nothing: "do I hold sim?")
  dibs jobs [--since 1h] [--json]          every job here: running, paused, waiting, and those that ended lately with
                                           their exit codes. The ids are what dibs stop, boost and pause take
  dibs help json                           data instead of sentences: --json on dibs, why, mine, jobs, questions, threads,
                                           disk and history, in one documented layout (schema 1). dibs run --json (or
                                           DIBS_JSON=1): its end as one JSON line on stderr, after the end line
  dibs alerts [--json] [--all]             what's wrong, each with its fix: long waits, memory holding work back, stuck or failed
                                           jobs, dibs's services and hook, a full disk. dibs alerts dismiss <id|all> closes one for a day
  dibs doctor [--check]                    checks every state file parses and no lease or waiter is left from a process that
                                           ended, and puts right what it can (a broken file from its last good copy); --check only looks
  dibs history [--since 7d] [--json]       what happened: busy time, waits and who waited, by resource, agent and hour
  dibs disk [--json] [--fresh]             what fills the disk. First the biggest folders on the machine, dibs's or not (simulators,
                                           agents' worktrees, swap, DerivedData, caches, Claude Code's temp folder): what each is, who
                                           made it, when it was last used, whether it's safe to delete and the command. Merged worktrees
                                           untouched for days are listed as likely removable. dibs deletes none of it. Measured at most
                                           every 10 minutes (--fresh: now), a minute at most. Then each session's scratch folder and the
                                           folders it marked, what grew lately, and each running session's share (an even split of
                                           what's free above minDisk, or diskShare in config.json). Over it, or growing 1 GB between readings, its agent is told
  dibs disk add <dir> [<dir>...]           a folder your session made (a worktree, build output) that dibs deletes 30 minutes
                                           after your session ends. Never in Claude Code's temp folder, ~/Library (but a
                                           DerivedData folder), your home folder's own, or a repository's checkout (worktrees are fine)
  dibs disk keep <dir>  |  dibs disk list  don't delete it after all  |  what's marked, and what dibs deleted
  dibs secret set|run|rules|list|log|revoke   credentials agents use without seeing them: dibs secret run NAME -- <cmd> sets $NAME
                                           for that command alone (dibs secret help)
  dibs recap [--since 2h|09:00] [--json]   what happened since your last look: tasks done and stuck, agents that stopped
                                           mid-task, failed runs, decisions made without you, notes (an agent's look starts
                                           12h back and moves nothing)
  dibs trail [--since 2h|09:00] [--agent <name>] [--json]
                                           what agents did, as dibs saw it (not their words): commits, pushes, merges,
                                           tags, releases, pull requests, App Store Connect uploads, test suites, deploys
  dibs brief [--json]                      what needs the person and only them, the last thing each of their agents told them,
                                           and what got finished. Plain dibs prints it at the person's own terminal; the
                                           page, the apps, notifications and Claude (MCP) say the same
  dibs agents [--json]                     each agent in plain words: what it's for, what it needs from you, what blocks it,
                                           what it's doing, its plan and what its runs meant ("Tests pass, 212 of 212")
  dibs stats [--json]                      waits against run times, today and the last 7 days: median and 90% by resource
  dibs stats --me | --agent <name> [--since 30d] [--json]
                                           per agent and resource: run and wait time, failures by exit code, what held
                                           jobs back, top commands, ETAs met, the machine's load and memory over time

${LATER_HELP}

work with other agents
  dibs yield <agent> [<res>]               let another agent go first (and release your hold on what they need)
  dibs tell <agent> "..." --wait 5m        a message, then wait for that agent's answer (dibs say --to you) and print only it;
                                           exit 75: no answer in time (the message stays with them)
  dibs who knows <path|words> [--all] [--json]
                                           which agents know it, best first, and why: files they edited or read, file
                                           leases, runs (dibs who knows "iOS build"), progress tasks, session titles and
                                           branches. No model reads anything. Exit 1: nobody matched
  dibs tell --who-knows <path|words> "..." [--wait 5m]
                                           the same message dibs tell sends, to the best match that's still running
                                           (listening first); it hears why it was picked. Exit 1: nobody fits, nothing sent
  dibs tell --all "..."                    the same message to every agent running here (Claude Code sessions, their recent
                                           subagents, and listeners outside Claude Code)
  dibs handoff "title" [--to <agent>] [-m "context"]
                                           hand a task to that agent, or to whichever agent on your project (dibs project) takes
                                           it first. It hears it as a message; you hear when it's taken and when it's done
  dibs handoff take|done|back|cancel <id>  take one (w3); finish it (done w3 "what you did"); give it back ("why"): open to
                                           any agent again; drop it. A taker whose session ends gives it back on its own
  dibs handoff give <id> <agent>           an open one is that agent's to take, and it hears it now
  dibs handoff list [--all] [--json]       open and taken handoffs (--all: closed ones too). A session that ends with work
                                           open (its last post not --done, or a handoff it had taken) leaves a handoff
                                           of it: what dibs knows (git state, its task and posts, questions, file leases),
                                           offered to an agent listening in the same project, else shown to the person
  dibs review request [<branch>|<from>..<to>] [-m "what to look at"] [--to <agent>] [--repo <dir>] [--pr <n>]
                                           another agent reviews the change (no branch: the one checked out, against main).
                                           dibs picks one running here that knows the area, never your own session; it hears
                                           the request as a message from you, and you hear its answer the same way
  dibs review approve|changes <id> "notes" answer a review you were asked for (r3); changes needs notes. Its author is told
  dibs review list [--all] [--json]  |  dibs review cancel <id>  |  dibs review check [<branch>] (exit 0: approved, 1: not)
                                           A repo whose .dibs.json says "reviewBeforeMerge": true gets its merges and pushes
                                           into main turned away by the hook until that commit has an approving review

shared work (one item per job, claimed by one agent at a time; handoffs are items too, and h3 still means w3)
  dibs work [list] [--takeable] [--all] [--json]
                                           what's in flight: who has what, what's blocked and why, what's done and
                                           its proof. Progress tasks show here too
  dibs work add "title" [--goal "done when..."] [-m "context"] [--after w2,w5] [--files 'src/auth/**'] [--to <agent>]
                                           work any agent can claim (--to: that one). --after: it can't be claimed until
                                           those are done. --files: dibs work next skips it while another agent edits them.
                                           It's for your project (--project <name> for another); --no-pickup: never offered
  dibs project [<name>|off] [--json]       which product you work on. Items and handoffs for anyone go only to agents on
                                           the project of whoever made them; an agent on none is offered nothing
  dibs work pickup [on|off]                offer open items to agents listening with nothing on, on the item's project.
                                           Unclaimed in 10 minutes, it goes to the next. Off unless turned on
  dibs work next | claim <id>              claim the oldest item you can take, or that one (exit 1: none, or taken)
  dibs work done <id> ["what you did"] [--commit <sha>] [--url <url>] [--build <n>]
                                           close it. dibs attaches proof it checked: your last dibs run that passed since
                                           you claimed it, and your commit (HEAD if made since, or --commit, which must
                                           exist). --url and --build are kept as your word. Shown as "done, proved by: ..."
                                           or "done, no proof"
  dibs work block <id> "why" [--after w7] | unblock <id> | back <id> ["why"] | drop <id> ["why"] | show <id> [--json]
  dibs progress "..." --task w3 [--done|--blocked]
                                           posts under an item's id are its log; --done closes it, --blocked blocks it
  dibs halt [--for 7m|--until 14:30] -m "why"   no new dibs job starts on this machine until then (no time: until lifted);
                                           running ones go on. Every agent running here is told. dibs halt off lifts it;
                                           dibs halt says whether one is on
  dibs ask "..."                           send a request or bug report to whoever maintains dibs

ask the person (one-way doors only)
  dibs question "..." --recommend <option> -m why [--options a,b] [--one-way "what can't be undone"] [--for <person>] [--wait]
  dibs question "..." --needs-you "sign in to GitHub in the bison tab" --options done,cant --recommend done -m why --wait
                                           what only the person can do (a login, a captcha, a code on their phone) reaches them too
                                           without --one-way: decided at once with your recommendation (printed on
                                           stdout, logged, shown to the person as done). With it: queued for the person;
                                           --wait prints only the answer; --timeout 1m caps the wait (exit 75: no answer
                                           by then, or dismissed; a question asked first without --wait stays open for the person)
  dibs questions [--json]                  open questions first, by priority then age
  dibs answer <id> <text>                  answer one with an option or any words (words reach the asker as a message too)
  dibs questions dismiss <id>              dismiss one; its waiting agent gets exit 75
                                           A past decision that clearly matches, in this project, answers instead of the person
                                           (stdout as an answer; one-way doors only from the person's own): --again asks anyway
  dibs decide "use Postgres 16 for staging" -m why [--tags a,b] [--everywhere]
                                           keep a decision for this project (or every project) for agents to look up
  dibs decisions [--about words] [--project] [--all] [--json]
                                           every answered question, two-way door and kept decision, closest first with --about;
                                           --project: this folder's project only; --all: revoked ones too
  dibs decisions revoke <id> [-m why]      take one back: it's never cited again
  dibs hours [09:00-23:00|off] [--json]    the person's hours: outside them, questions below urgent wait for morning
  dibs question "..." --about testflight ...   names the kind of question, so a standing rule about that kind can answer it
  dibs rules [--json]                      the standing rules: each answers every question asked with its --about at once,
                                           one-way doors too (never --needs-you; an agent's rule: two-way doors only), and says so to the asker and the person
  dibs rules add --about <kind> --answer <a> [--if word,word] [--unless word] [--between 18:00-08:00|--after 18:00|--before 09:00] [-m why]
                                           --if: every word in the question itself; --unless: none anywhere in it. Rules
                                           that cover a question and disagree answer neither
  dibs rules test "..." --about <kind> [--options a,b] [--one-way "..."] [--at 19:00]
                                           would a rule answer it, and why each rule of that kind steps aside (exit 1: none would)
  dibs rules remove <id>                   that kind of question goes the usual way again
  dibs doors on|off [--json]               opt-in, off by default: the guard turns away an agent's commands that can't be undone
                                           (force pushes over main, production deploys, TestFlight and App Store uploads,
                                           publishes, rm -r of home-level folders, DROP TABLE, purchases) until the person
                                           answers yes to dibs question --about <kind>. dibs doors allow|block <kind>: standing
                                           yeses (the person only); dibs doors check "<command>"; dibs doors help
  dibs attention [<n>|off] [--json]        phone notifications an hour at most (default 6). Past it, only urgent questions
                                           buzz; the rest wait for the next batch, or the recap
  dibs people [--json]                     who's here. With two or more, dibs says who asked, answered and sent each message
  dibs people add|set <name> [--user <macOS user>] [--device <id>] [--hours 09:00-18:00|off] [--notify all|asks|off]
                                           an agent's owner: DIBS_PERSON, else its project's .dibs.json ("owner": "sam"),
                                           else the macOS user running it. dibs people remove <name>; dibs people me: whose you are
  dibs say "..." [--as label] [--to person] an FYI to the person in your thread: progress, done, blocked on X.
                                           --to person: a reply to what they said (the desk's answers); --to <agent>: a message to that agent,
                                           the same as dibs tell
  dibs say|tell ... --file <f> --report <r.md> --link <path>
                                           attach files (copied when sent, up to 25 MB each, 10 a message), a markdown
                                           report, or a live file or folder on this Mac. The person opens them on the
                                           page and the phone; an agent gets each one's path here. Key and password files are refused
  dibs poll "question" --option A --option B [--multi] [--to <agent>]
                                           a poll for the person (or that agent); every vote reaches you as a message
  dibs poll vote <id> <option>...          vote (again to change it); dibs poll results <id> [--json]; dibs poll close <id>
  dibs pending [--mine] [--json]           everything waiting on the person: open questions, polls, needs-you notes
                                           (--mine: what you asked); dibs pending clear <id> dismisses one

money (the ledger is what agents and dibs record; dibs reads no bills)
  dibs spend check <amount> --on <category> -m "why" [--project p] [--recommend yes|no] [--timeout 10m] [--no-wait]
                                           before committing money: exit 0 within every cap that covers it. Over one, the
                                           person decides (a one-way door only they can answer, waited for like question --wait): yes is exit 0,
                                           anything else is printed and exits 78; no answer in time is 75
  dibs spend <amount> --on <category> -m "what" [--project p] [--against s3]
                                           record money as you commit it (the project is the repo's unless --project).
                                           --against draws a payment from a hold. Prints its id (s4)
  dibs spend hold <amount> --on <category> -m "what" [--for 30d]
                                           a budget you're about to set: counts against caps until closed or --for runs out
  dibs spend close <id>                    end a hold; what's left of it stops counting
  dibs spend cap <amount|off> --per day|month [--on <category>] [--project p]
                                           a cap on all spend, a category, a project or both; past 80% the person's phone hears
  dibs spend [--since 30d] [--json]        this month: caps, spend by project, agent and category, open holds, the latest
  On-demand VMs record their own time (machines.ondemand "perHour" in config.json)

progress (post as often as you commit)
  dibs progress "..." [--task <name>] [--eta 30m|17:30] [--done|--blocked]
                                           what you just did, found or decided, in a sentence or a paragraph. The person
                                           reads every post live; other agents read them too. Post at each step, not at the end
  dibs progress [--agent <name>] [-n 50] [--json]   recent posts
  dibs progress list [--all] [--json]      your session's open tasks (--all: every session's), owner, state, ETA, last post
  dibs progress 40% | 1200/9000 ["what's counted"] [--job <id>]
                                           from inside a long dibs run job (it sets DIBS_LEASE): how far along it is, so
                                           the board and waiters see a time left. --job names the job from outside it

the person's page and MCP server
  dibs web [--port 7421] [--bind <address>] every agent's jobs, tasks and posts at http://127.0.0.1:7421, and the same as
                                           MCP tools at /mcp (read-only unless signed in with --allow-actions). dibs service install web keeps it up
  dibs on | dibs off                       turn dibs on: it starts what it needs, now and at login, and your agents take
                                           turns without being told. off stops all of it and keeps what it knew
  dibs open                                your page in your browser, signed in: what needs you, and how your agents are doing
  dibs connect                             one code, for a phone (scan it) or another computer (dibs connect <code>). The phone
                                           can read and answer your agents, with Face ID each time. Agents on the two computers
                                           can message each other, and do nothing else there
  dibs connect <code>                      on the other computer: the code dibs connect showed on the first
  dibs connect --account [--allow-actions]   see all your Macs in any browser you sign in with: run it once on each Mac. It
                                           doesn't join the Macs together; dibs connect --machine does
  dibs connect --list | --remove <id>      everything connected to this Mac; disconnect one
  dibs connect --no-actions <id>           that phone or browser can't change jobs or settings any more; looking, and talking with
                                           Face ID, stay as they were. No pairing again
  dibs connect --approve <code>            let a new browser of your dibs account in: the 6 digits it shows
  dibs connect --accounts [--json]         the dibs accounts this Mac is on, and the browsers waiting for its approval
  dibs connect --refuse <id>               turn down a waiting browser (its id from dibs connect --accounts)
  dibs pair                                a one-time code to sign the page or an MCP client in (10 minutes, one use)
  dibs pair --allow-actions                a code that also lets an MCP client act: post progress, answer, message agents, hold,
                                           boost, pause, resume and stop jobs, as an agent named after it (mcp-<name>)
  dibs pair --allow-commands               all that, and queue_run: commands to run on this Mac, as dibs later. Only on this
                                           Mac's own MCP (127.0.0.1:7421/mcp), never through mcp.dibs.cc
  dibs pair --list | --revoke <id|all>     what's signed in (MCP clients: can act or look only; on the coordinator, its machines)
  dibs pair --machine [--name x]           on the coordinator: a one-time code another machine joins with (10 minutes, one use);
                                           dibs pair --revoke <machine> removes one that joined
  dibs pair --remote [--allow-actions]     a one-time QR code, and a code to type, to pair a phone or any browser with https://app.dibs.cc,
                                           end-to-end encrypted through the relay (dibs service install relay keeps it connected).
                                           It can only look unless --allow-actions: then it can also pause, resume, stop and
                                           reorder jobs and change settings such as your hours, with no Face ID. The hook never
                                           changes remotely
  dibs pair --remote --allow-talk          for a phone: everything --allow-actions lets it do, and it may also message agents and
                                           answer their questions, asking for Face ID every time; agents read it as the person
  dibs pair --remote --allow-talk --no-actions   for a phone: message agents and answer them with Face ID, and nothing else
  dibs pair --remote --for <person>        (or dibs connect --phone --for <person>) the phone is that person's once it pairs (dibs people)
  dibs relay [--url wss://app.dibs.cc]     the relay connection itself, in the foreground
  dibs relay mcp on|off                    let MCP clients (another Claude account's connectors) reach this Mac's read-only MCP at
                                           https://mcp.dibs.cc/mcp through the relay, signing in with a dibs pair code. Off by default

talk with your agents
  dibs threads [--json]                    one thread per agent: its notes, questions, and your messages
  dibs threads read <agent>                the conversation; marks its notes read
  dibs tell <agent> "..."                  a message for that agent: it gets it with its next tool call, or as it
                                           finishes its turn, or at once when it's idle. From an agent, it says which agent sent it
  dibs tell "<agent>@<computer>" "..."     the one of that name on a linked computer (dibs connect --list), when this one has one too
  dibs tell desk "..."                     to the agent config.json names as "desk": it answers with dibs say --to person
  dibs listen [--for 30m] [--json]         waits until a message, an answer, a vote, work handed to you or a notice you should
                                           act on is queued, prints all of it and exits 0; no time limit unless --for (exit 3:
                                           none in time), and it ends quietly with your session. A dibs update doesn't end it,
                                           and a second one waits behind the first instead of ending it. Start it with run_in_background at the start of
                                           a session and again each time it exits: its exit wakes you even while idle
  dibs listen --stream                     the same, but it never exits for a message: one line per message, and it keeps
                                           listening. For Claude Code's Monitor tool, where each line is a notification
  dibs council "question" [--voices a,b] [--via claude,codex] [--mode merge|critique|debate]
                                           ask several headless agents at once, each with its own system prompt and model,
                                           and combine their answers with the disagreements kept (dibs council help)

several machines
  dibs run <res> --anywhere -m "..." -- <cmd>       run it on whichever machine would start it soonest (maybe this one)
  dibs run <res> --on <machine> -m "..." -- <cmd>   run it on that machine
  dibs machines                            every machine, its load and line, and the jobs moving between them
  dibs serve                               be the coordinator (one machine does this); then dibs pair --machine or dibs invite <machine>
  dibs join <code> [--at <address>]        join with a code from dibs pair --machine: finds the coordinator on this network
                                           or through Tailscale (--at when it's elsewhere), then dibs service install worker
  dibs join <url> <token> [--name x]       connect this machine to a coordinator with a line from dibs invite
  dibs worker                              take jobs here (dibs service install worker keeps it running)
  dibs leave                               this machine out of its group: it stops taking jobs and forgets the coordinator.
                                           On the coordinator, only once no other machine is joined (dibs kick each first)
  dibs invite <machine>                    on the coordinator: a token for that machine, and the join line to run there
  dibs kick <machine>                      on the coordinator: remove it now; its jobs stop and its token stops working
  dibs limit <machine> --only test,heavy   on the coordinator: the only jobs it takes from others (--any lifts it)
  dibs limit <machine> --sends test|none   on the coordinator: the only jobs it may send to other machines
  .dibs.json {"stayOn": ["mini"]}          at a project's root: the machines its code may go to (besides its own)
  dibs service install|remove|status [serve] [worker] [throttle] [web] [relay]   start them at login and keep them up
  join, leave, invite, kick, limit, service, guard install/remove, pace, hours, rules, attention and cap go in the history with who ran them

priorities and pauses (ids are the #numbers beside each job on the board; anyone, person or agent, on any job, no --owner needed;
  every answer names whose job it was, the history keeps who did it, and a stopped job's agent is told)
  dibs boost <id|agent> <prio> [-m why]    change a waiter's or running job's priority: re-ranks it, and moves a run
                                           onto or off the efficiency cores (an agent name changes all its work).
                                           An agent raising a job to high or urgent passes -m, which everyone sees
  dibs pause <id> [--force] [-m why]       freeze a running job where it stands; it keeps its lease (sim, xcode-build
                                           and deploy need --force: frozen midway they can fail)
  dibs resume <id> [-m why]                continue a paused job
  dibs stop                                your running and waiting jobs, with their numbers
  dibs stop <id> [<id>...] [-m why]        end a job, anyone's, and kill its processes, as a crash would; its agent is told
  dibs stop <words> | mine                 your one job whose -m or command has those words; every job of yours
  dibs cap <agent> <prio|off>              that agent's work never waits or runs above prio until off

other
  dibs port                                print a free port
  dibs sims [swap <name>|prune]            the simulators behind sim-own: 3 at most, opened and closed again. swap makes one
                                           another kind (--device, --ios), prune deletes the idle ones; both only by the person
  dibs pace [quiet|normal|max|off]         how hard dibs drives this machine: quiet keeps the fan calm, max finishes fast
            [--away on|off]                on normal, jobs may use more of a Mac while nobody's at it (on unless you say)
  dibs throttle [--watch]                  move CPU hogs running outside dibs to background priority when the machine is hot
  dibs setup scratch [--size 40G]          print the one-time commands for a capped volume for build output (--check: how full)
  dibs changes                             what changed in recent versions
  dibs guard install|remove|status|check|serve   a hook that runs heavy commands through dibs when an agent forgets,
                                           in Claude Code, or --for codex, gemini, cursor or opencode (a plugin there)
  dibs init [--repo] [--remove]            write dibs.md (the agent instructions) and a note pointing at it in ~/.claude/CLAUDE.md,
                                           ~/.codex/AGENTS.md, ~/.gemini/GEMINI.md, OpenCode's AGENTS.md and this repo's CLAUDE.md
                                           and AGENTS.md, each tool's only where it's set up (install does it; --repo makes
                                           this repo's CLAUDE.md; --remove takes it all out; DIBS_NO_AGENT_NOTES=1 skips it)

flags
  -m "why"          shown to everyone (required with urgent and high)
  -p <level>        priority, how far it moves you in the queue:
                      urgent (1)  2 hr ahead     something is broken or a person is waiting now
                      high   (2)  1 hr ahead     on the critical path
                      normal (3)  arrival order
                      low    (4)  10 min back    nobody is waiting on it; runs at background priority
                      idle   (5)  60 min back    only when nobody else waits; runs at background priority
                    low and idle runs may be paused (not killed) for urgent or high work, or under memory pressure;
                    any other job only with --pausable.
                    On macOS background priority slows a job's disk and its new network connections too, not just CPU:
                    an upload, download or deploy runs at -p normal
  --by 23:30|20m    deadline: as it nears you move up the queue (up to an hour), and you're warned if it's at risk
  --est 5m          how long the job takes, when dibs has no history for it. Short jobs move up a little
  --quick           it takes under 15 s (quickUnder): it starts at once, past the line and full slots, at most 2 at a time.
                    On the simulator, or a deploy of the same repo, it goes to the front of the line instead. Trusted the
                    first time; a run that goes over loses the pass until it runs under again. A command dibs has seen run
                    under 15 s gets it without the flag
  --cost 3          tokens a quota:<name> job takes from its bucket (default 1)
  --mem 4G          memory the job needs (default from the resource): a first guess. dibs measures what it
                    really uses, and once this command has run in this repo it plans at that peak plus a margin,
                    more or less than --mem
  --pausable        dibs run: this job is safe to pause, or to stop at its next checkpoint. Urgent or high work,
                    or work that has waited 20 min, may pause it for a slot (it resumes after), or for memory send
                    it SIGUSR1 ($DIBS_CHECKPOINT_SIGNAL): save your progress and exit 0, and dibs runs the same
                    command again behind that job. Not out in 2 min, it's ended. Never done to a job without it
  --ios 26.5        sim-own: a simulator on that iOS version, instead of the newest one installed
  --device "iPhone SE"   sim-own: that model, instead of an iPhone 17. dibs keeps 3
                    simulators at most and opens them again; it makes no others, and neither should you
  --no-sim          sim-own: your turn and its memory, but dibs opens no simulator, for a script that opens one itself
  --fresh           sim-own: a simulator without the last job's apps and permissions. Otherwise yours from your
                    last job, with its app, still up if that job ended under 10 min ago
  --photos          sim-own: leave Apple's photo scanner running in the simulator, for a job that tests photo search,
                    people or memories. Otherwise dibs stops it, since it can keep half the cores busy for minutes
  --cpu 2           cores the job keeps busy (default from the resource)
  --disk 10G        free disk the job needs
  --port NAME       put a free port in env NAME for the command (repeatable)
  --wait            wait in the queue as long as it takes. The default inside Claude Code, which moves a
                    tool call that reaches its timeout to the background instead of killing it
  --max-wait 8m     stop waiting after this with exit 75. The default (8m) everywhere else
  --no-wait         don't wait at all
  --time-limit 1h   end the command if it runs longer than this, counted from when it starts, never the wait
                    in line (exit 124). Use this, not timeout(1) around dibs: that clock counts the wait too
  --notify <file>   when dibs exits, append one JSON line to file: {"code", "started", "res", "cmd", ...}
  --as label        a label shown next to your agent name (for subagents)
  --json            machine-readable output (board, when, mine, requests, machines, history, questions, threads, hours, rules, attention, pace, guard status)
  --anywhere        send it to the least busy machine (see "several machines")
  --shards N        split a playwright test, vitest or node --test run into N pieces across machines, output and exit codes merged.
                    vitest and node --test suites that usually take over 5 minutes split in two on their own; --no-shard keeps one
  --on <machine>    send it to that machine
  --bring <path>    with --anywhere/--on: copy this file or folder back when the job ends (repeatable)

Your place in the queue is your arrival time, moved by priority, a near deadline, a short known run time
(up to 5 min), heavy use of the same resource in the last hour (up to 10 min back), and already holding a
lease (like high). dibs why says which moved you; dibs why --detail shows the math.

Agents are listed by session name, the same name SendMessage uses.
Resources: sim, sim-own, xcode-build, playwright, test, deploy, heavy, env:<name> and account:<name> (one per project),
or any name you make up (use the same one as others).
quota:<name> is a rate limit shared by every script here (config.json "quotas": {"asc": {"per": "1h", "limit": 300}}):
a job waits until its bucket has --cost tokens, so scripts calling one API wait instead of getting 429s.
Subagents: with dibs guard installed, at most agents.slots (default 8) run at once across every Claude Code
session here. A spawn past that is denied, unless the session has none running; wait for one of yours to finish.
A profile is a name for a resource with its ports and sizes, set once in config.json "profiles":
{"playwright:web": {"res": "playwright", "ports": ["WEB", "API"], "mem": "3G", "cpu": 2}}, then dibs run playwright:web -m "..." -- <command>.
files:<path or glob> is a file lease: while you hold it, dibs guard turns away other sessions' edits and writes there.
sim is the one shared booted simulator. sim-own gives your command a private one, and keeps it up 10 min for your next job: its udid is in $SIM, its name in $SIM_NAME.
Exit codes: the command's own, or 75 gave up waiting (NOT a failure: your command never started; run the
same command again within 2 minutes to keep your place; for dibs tell --wait and dibs question --wait: no answer in time;
for --after and --after-ok: the job it waited on never ran, or with --after-ok failed, so nothing ran: see to that job first), 74 this run can't fit on this disk even empty of
other jobs, or its wait limit ran out on disk (low disk otherwise just means you wait),
76 lost the coordinator or the other machine before the job started (safe to send again),
77 lost it after the job started on another machine (it may have run: check before running it again),
78 refused, nothing ran: dibs secret run (a rule, or the person said no or an agent answered for them), dibs spend check
(over a cap and the person didn't say yes: don't spend it), a one-way environment such as env:prod the person said no to (don't retry), or dibs answer on a question only a person may answer,
124 ran past its --time-limit and was stopped, 127 command didn't start, 2 bad usage (also: you already have this exact command waiting or running),
1 nothing matched (mine, release, a handoff or work item already taken, dibs work next with nothing free, who knows, dibs review check with no approval), 3 dibs listen heard nothing in time, 70 dibs itself crashed (a bug in dibs; report it: dibs ask "...").
A job sent to another machine takes the git working copy (tracked files plus new ones git doesn't ignore;
outside git, the folder minus build output). .env files, keys and certificates never leave this machine.
Config: ${paths.config}`;

// One topic of dibs help all, or null. A section runs to the next blank line; exit codes
// run from their own line to the paragraph after them.
function helpTopic(name) {
  const head = TOPICS[TOPIC_ALIASES[name] || name];
  if (!head) return null;
  if (head === 'Exit codes:') return HELP_ALL.slice(HELP_ALL.indexOf(head), HELP_ALL.indexOf('\nA job sent to another machine'));
  if (head === 'run it later') return LATER_HELP;
  return HELP_ALL.split('\n\n').find(b => b.startsWith(head)) || null;
}

// dibs help all as entries: each command's line with the lines under it.
const entries = () => {
  const out = [];
  for (const l of HELP_ALL.split('\n')) {
    if (/^  dibs\b/.test(l)) out.push([l]);
    else if (/^ {3,}\S/.test(l) && out.length && out.at(-1).open !== false) out.at(-1).push(l);
    else if (out.length) out.at(-1).open = false;
  }
  return out.map(e => e.join('\n'));
};
// One command's own part of dibs help all, or null.
const commandHelp = name => entries().filter(e => new RegExp(`\\bdibs ${name}\\b`).test(e.split('\n')[0])).join('\n') || null;
const HELP_FOUND = 8;   // entries shown for a word that's no command and no topic
async function help(name) {
  if (CONNECT_WORDS.has(name)) return (await import('../src/connect.mjs')).menu();
  const known = ALIASES[name] || name;
  const text = helpTopic(name) || (VERBS.has(known) && (commandHelp(name) || commandHelp(known)));
  if (text) return console.log(text);
  const near = nearest(name, [...VERBS]);
  if (near) die(`no help for ${name}. Did you mean dibs help ${near}?`);
  const found = entries().filter(e => e.toLowerCase().includes(name.toLowerCase()));
  if (!found.length) die(`no help topic ${name}. Topics: ${Object.keys(TOPICS).join(', ')}. Everything: dibs help all`);
  console.log(`Commands that mention "${name}":\n\n${found.slice(0, HELP_FOUND).join('\n')}${found.length > HELP_FOUND ? `\n\n${found.length - HELP_FOUND} more in dibs help all` : ''}`);
}

function parse(argv) {
  const o = { res: [], cmd: null, ports: [], bring: [] };
  const dd = argv.indexOf('--');
  if (dd >= 0) { o.cmd = argv.slice(dd + 1); argv = argv.slice(0, dd); }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => argv[++i] ?? die(`${a} needs a value`);
    if (a === '-m' || a === '--msg') o.purpose = next();
    else if (a === '-p' || a === '--priority') { o.prio = priority(next()); if (!(o.prio in PRIORITY_SHIFT)) die(`priority is one of ${PRIORITIES.join(', ')} (or 1-5)`); }
    else if (a === '--by') o.by = deadline(next());
    else if (a === '--est') o.est = ms(next());
    else if (a === '--quick') o.quick = true;
    else if (a === '--pausable') o.pausable = true;
    else if (a === '--photos') o.photos = true;
    else if (a === '--fresh') o.fresh = true;
    else if (a === '--ios') o.ios = next();
    else if (a === '--device') o.device = next();
    else if (a === '--no-sim') o.noSim = true;
    else if (a === '--cost') { o.cost = Number(next()); if (!(o.cost > 0)) die('--cost takes a number of tokens above 0'); }
    else if (a === '--mem') o.mem = bytes(next());
    else if (a === '--cpu') { o.cpu = Number(next()); if (!(o.cpu >= 0)) die('--cpu takes a number of cores'); }
    else if (a === '--disk') o.disk = bytes(next());
    else if (a === '--max-wait') o.maxWait = ms(next());
    else if (a === '--no-wait') o.maxWait = 0;
    else if (a === '--wait') o.maxWait = Infinity;
    else if (a === '--time-limit') { o.timeLimit = ms(next()); if (!(o.timeLimit > 0)) die('--time-limit takes how long the command may run once it starts, like --time-limit 1h'); }
    // timeout(1)'s word, which agents reach for: its clock would count the wait in line too.
    else if (a === '--timeout') die('dibs run has no --timeout. --time-limit 1h ends the command an hour after it starts (the wait in line never counts); --max-wait 10m limits the wait.');
    else if (a === '--notify') o.notify = next();
    else if (a === '--for') o.for = ms(next());
    else if (a === '--lease') o.lease = Number(next());   // src/thin.sh's, on its turn
    else if (a === '--after') o.after = next();
    else if (a === '--after-ok') { o.after = next(); o.afterOk = true; }
    else if (a === '--since') o.since = next();
    else if (a === '--as') o.as = next();
    else if (a === '--port') o.ports.push(next());
    else if (a === '--json') o.json = true;
    else if (a === '--detail') o.detail = true;
    else if (a === '--watch') o.watch = true;
    else if (a === '--anywhere') o.anywhere = true;
    else if (a === '--shards') { o.shards = Number(next()); if (!(Number.isInteger(o.shards) && o.shards >= 1 && o.shards <= 8)) die('--shards takes how many pieces to split a suite into, 1 to 8 (1: none)'); }
    else if (a === '--no-shard') o.shards = 1;
    else if (a === '--on') o.on = next();
    else if (a === '--bring') o.bring.push(next());
    else if (a === '--name') o.name = next();
    else if (a === '--at') o.at = next();
    else if (a === '--ephemeral') o.ephemeral = true;   // a worker on an on-demand VM (src/ondemand.mjs)
    else if (a === '--listen') { o.listen = Number(next()); if (!(o.listen > 0 && o.listen < 65536)) die('--listen takes a port number'); }
    else if (a === '--bind') o.bind = next();
    else if (a === '--only') { o.only = next().split(',').filter(Boolean); if (!o.only.length) die('--only takes resource names, e.g. --only test,heavy'); }
    else if (a === '--any') o.any = true;
    else if (a === '--sends') { const v = next(); o.sends = v === 'none' ? [] : v.split(',').filter(Boolean); if (v !== 'none' && !o.sends.length) die('--sends takes resource names, e.g. --sends test,heavy, or none'); }
    else if (a === '--force') o.force = true;
    else if (a === '--size') o.size = next();
    else if (a === '--check') o.check = true;
    else if (a.startsWith('-')) die(`unknown flag ${a}. Every flag: dibs help all`);
    else o.res.push(...resList(a).map(r => fileRes(r) ?? die("files: needs a path or glob, e.g. 'files:src/auth/**'")));
  }
  return o;
}

// The first time each agent session runs a new version, a few lines on what to do
// differently (src/news.mjs whatsNew), and dibs news for the rest. Only for an agent that ran an older one here: a brand-new
// install, or a session that never ran dibs before, has nothing to compare.
// Written to stderr, so it never lands in output a script reads.
function announce() {
  const id = identity();
  const key = String(id.spid || id.who);
  const before = seenBy(key);
  // Already heard of this one, or of a newer one (a dibs listen told it of an update this older
  // process hasn't been replaced by yet): nothing to say, and never move it back.
  if (before === VERSION || (before && newer(before, VERSION))) return;
  markSeen(key, VERSION);
  if (before) process.stderr.write(`${whatsNew(before, VERSION).join('\n')}\n`);
}

// An npm install has no install script (the package runs none, by design), so the first
// command after an install or upgrade writes dibs.md and the agents' notes (src/notes.mjs).
// Only from node_modules: a checkout or install.sh's folder has dibs init and install.sh.
async function npmNotes() {
  if (!ROOT.split(path.sep).includes('node_modules')) return;
  try {
    const notes = await lazy('notes');
    if (!notes.stale()) return;
    for (const f of notes.write()) process.stderr.write(`dibs: wrote ${f}\n`);
  } catch (e) { process.stderr.write(`dibs: couldn't write dibs.md or the agents' notes (${e.message}). dibs init tries again\n`); }
}

// A caller with no hook to hand it notices (outside Claude Code) gets them here.
function notices() {
  if (process.env.CLAUDE_CODE_SESSION_ID) return;
  const n = noticesFor(identity().who);
  if (n) process.stderr.write(`${n}\n`);
}

// Old names keep working, so nothing that already calls dibs breaks.
const ALIASES = { done: 'release', renew: 'hold', news: 'changes', cool: 'throttle', ls: 'status', board: 'status' };
const VERBS = new Set(['run', 'hold', 'release', 'when', 'why', 'mine', 'who', 'yield', 'ask', 'requests', 'port', 'throttle', 'changes', 'status', 'help',
  'machines', 'serve', 'join', 'leave', 'worker', 'service', 'invite', 'kick', 'limit', 'guard', 'sims', 'pace', 'setup', 'history', 'stats',
  'jobs', 'question', 'questions', 'answer', 'hours', 'say', 'tell', 'threads', 'listen', 'boost', 'pause', 'resume', 'stop', 'cap', 'later',
  'progress', 'web', 'pair', 'relay', 'connect', 'alerts', 'init', 'halt', 'handoff', 'council', 'recap', 'decide', 'decisions', 'trail', 'rules', 'attention', 'work', 'secret', 'people', 'project', 'spend', 'review', 'disk', 'env', 'agents', 'poll', 'pending', 'brief', 'on', 'off', 'open', 'doctor', 'doors']);

// A job sent from another machine ends when the worker that started it does,
// even if the worker was killed outright and couldn't say so.
function followParent() {
  const parent = process.ppid;
  setInterval(() => { if (process.ppid !== parent) process.kill(process.pid, 'SIGTERM'); }, 2000).unref();
}

// A suite split across machines (src/shard.mjs), or null: --shards N, or on its own
// for a vitest or node --test suite that usually takes over 5 minutes, with an
// on-demand machine to send the other half to.
async function shardsFor(o, cfg) {
  if (!o.cmd?.length || o.shards === 1 || o.anywhere || o.on || o.lease || o.after || process.env.DIBS_SHARD) return null;
  const { sharder, runShards, AUTO_OVER, AUTO_SHARDS } = await lazy('shard');
  const split = sharder(o.cmd);
  if (!split) { if (o.shards > 1) die(`--shards splits a playwright test, vitest or node --test run, which this isn't: ${o.cmd.join(' ')}`); return null; }
  const { ondemandOf } = await lazy('ondemand');
  let vm = null;
  try { vm = ondemandOf(cfg).find(m => !m.temp)?.name || null; } catch {}
  let n = o.shards;
  if (!n && vm && split.which !== 'playwright') {
    const { typical } = await import('../src/schedule.mjs');
    const { history } = await import('../src/state.mjs');
    const { commandKey } = await lazy('acquire');
    if (typical(history(), `${o.res.join(',')}|${commandKey(o.cmd)}`) > AUTO_OVER) n = AUTO_SHARDS;
  }
  return n > 1 ? () => runShards(o, n, split, vm) : null;
}

async function main() {
  let argv = process.argv.slice(2);
  // Not for thin waits' own calls (_enqueue, _broker, _rewait, _leave): the broker follows
  // a remote job's worker for its waiter, and the broker outlives whoever started it.
  if (process.env.DIBS_REMOTE_JOB && !String(argv[0]).startsWith('_')) followParent();
  let verb = argv[0];
  if (verb === '--version' || verb === '-v' || verb === 'version') return console.log(VERSION);
  if (verb === '-h' || verb === '--help') verb = 'help';
  verb = ALIASES[verb] || verb;
  // dibs help json: the documented --json layout, as docs/json.md has it.
  if (verb === 'help' && argv[1] === 'json') return console.log(fs.readFileSync(path.join(ROOT, 'docs', 'json.md'), 'utf8').trimEnd());
  if (verb === 'help') {
    if (!argv[1]) return console.log((await import('../src/owner.mjs')).actor().agent ? HELP : PERSON_HELP);
    if (argv[1] === 'all') return console.log(HELP_ALL);
    return help(argv[1]);
  }
  // dibs <command> --help: that command's part. Not past a --, which is the wrapped command's own.
  const own = argv.includes('--') ? argv.slice(0, argv.indexOf('--')) : argv;
  if (VERBS.has(verb) && verb !== 'later' && own.slice(1).some(a => a === '--help' || a === '-h'))
    return CONNECT_WORDS.has(verb) ? help(verb) : console.log(commandHelp(verb) || HELP_ALL);
  if (verb === 'changes') return console.log(changelog().slice(0, 3).map(c => `${c.version}\n${c.body}`).join('\n\n'));
  // The hook runs on every Bash call: no config file writes, no what's-new notice.
  if (verb === 'guard') {
    const tools = argv.includes('--for') ? ` --for ${argv[argv.indexOf('--for') + 1]}` : '';
    if (argv[1] === 'install' || argv[1] === 'remove') (await import('../src/owner.mjs')).logChange(`guard ${argv[1]}${tools}`);
    return (await lazy('guard')).guard(argv.slice(1));
  }
  // src/thin.sh's own calls, not commands anyone types (src/broker.mjs).
  if (verb === '_broker') return (await import('../src/broker.mjs')).broker();
  // The Mac app's reader: its polls, answered by one process that stays up (src/reads.mjs).
  if (verb === '_reads') return (await import('../src/reads.mjs')).reads(readOne);
  if (verb === '_reap') return void (await import('../src/state.mjs')).withState(() => {});   // src/simctl.mjs later
  if (verb === '_rewait') { if (!(await import('../src/broker.mjs')).ensureBroker()) process.exitCode = 1; return; }
  if (verb === '_leave') return (await import('../src/broker.mjs')).leaveLine(Number(argv[1]), Number(argv[2]), argv[3]);
  let thin = null;
  if (verb === '_enqueue') {
    thin = (await import('../src/broker.mjs')).thinCall(Number(argv[1]), argv[3]);
    // Node's parent is the waiting shell; the caller, for twins and nesting, is the shell's parent.
    setCaller(Number(argv[2]));
    process.argv.splice(2, 4);   // the command as typed, for the line that says how to run it again
    argv = process.argv.slice(2);
    verb = argv[0];
  }
  calledVerb = verb;
  const cfg = loadConfig();
  // Services, jobs sent from another machine and scheduled ones have nobody to read the notes.
  // A thin waiter's turn has had them already, when it got in line.
  const lease = argv.slice(0, argv.indexOf('--') >>> 0).includes('--lease');
  // dibs listen starts with every session, used or not: what's new waits for a call that uses dibs. And it hands
  // over what's waiting itself, and ends with it: printed here, a message counted as delivered while the
  // listener ran on, and its agent heard nothing until that ended (Linux CI, 2026-12-27).
  if (!process.env.DIBS_REMOTE_JOB && !process.env.DIBS_LATER_JOB && !lease && !['serve', 'worker', 'service', 'relay', 'init'].includes(verb)) {
    if (verb !== 'listen') { announce(); notices(); }
  }
  if (verb !== 'init') {
    await npmNotes();
    // Not a thin waiter getting in line: that start is kept lean, and the agent's other calls keep dibs.md.
    if (!thin) (await lazy('notes')).keep();
  }
  // The person at a terminal wants to know what needs them, not every job: dibs board has those.
  // Agents, scripts and pipes still get the board.
  if (!verb && process.stdout.isTTY && !(await import('../src/owner.mjs')).actor().agent) return (await lazy('brief')).brief([]);
  // `dibs sim -- cmd` (no verb) means run; a bare `dibs` or `dibs --json` is the board.
  // `dibs -m why sim -- cmd` is a run too: anything with a command after -- is.
  if (!verb || (verb.startsWith('-') && verb !== '--' && !argv.includes('--'))) return status(parse(argv), cfg);
  if (!VERBS.has(verb) && !argv.includes('--') && !cfg.resources[verb] && !isFiles(verb) && !isQuota(verb) && !isEnv(verb)) {
    // `dibs list`, `dibs stauts`: a command that doesn't exist, not a run missing its --.
    const near = nearest(verb, [...VERBS, ...Object.keys(ALIASES)]);
    die(`unknown command ${verb}.${near ? ` Did you mean dibs ${near}?` : ''} Commands: dibs help. To run something: dibs run <resource> -m "..." -- <command>`);
  }
  const rest = VERBS.has(verb) ? argv.slice(1) : argv;
  if (!VERBS.has(verb)) verb = 'run';
  switch (verb) {
    case 'run': {
      const o = profiled(parse(rest), cfg);
      // Plain words for the person, before anything gets in line, here or on another machine.
      // A script's dibs run inside a run of its own (DIBS_LEASE) goes under that run's words.
      // Without a resource or a command, the usage error that says so comes first.
      if (o.res.length && o.cmd?.length && !(process.env.DIBS_LEASE && outerLease())) requireDeclaration(o, 'run', ['run', ...rest]);
      if (o.bring.length && !o.anywhere && !o.on) die('--bring only means something with --anywhere or --on');
      if ((o.anywhere || o.on) && o.res.some(isFiles)) die("file leases cover this machine's files. Take them here (dibs hold files:...), then send the job without them");
      if ((o.anywhere || o.on) && o.res.some(isEnv)) die(`${o.res.filter(isEnv).join(', ')} is leased on this machine, where its history is, so it can't go with a job to another. Run it here: dibs run ${o.res.join(',')} -- <command>`);
      if (o.after && (o.anywhere || o.on)) die('--after works for a run on this machine; for another, use dibs later --after');
      checkNames(o.res, cfg);
      simFlags(o, cfg);
      const shards = await shardsFor(o, cfg);
      // Paths thin waits don't cover: a shell's Node hands back to it to wait in Node; one already
      // the shell's own Node (src/broker.mjs inlineCall) just goes on here.
      if (thin?.inline && (shards || o.anywhere || o.on || o.after)) thin = null;
      if (shards) { if (thin) return thin.fat(); notifyOnExit(o); return shards(); }
      // Waiting thin covers a plain run here: the rest wait in-process.
      // A run sent to another machine waits there (thin, through its worker); --after waits outside the line.
      if (thin && (o.anywhere || o.on || o.after)) return thin.fat();
      o.thin = thin;
      notifyOnExit(o);
      return o.anywhere || o.on ? remoteRun(o, cfg) : run(o, cfg);
    }
    case 'machines': return machines(parse(rest));
    case 'serve': return (await lazy('serve')).serve(parse(rest));
    case 'join': return join(parse(rest));
    case 'worker': return (await lazy('worker')).worker(parse(rest), cfg);
    case 'invite': return (await lazy('admin')).invite(parse(rest));
    case 'kick': return (await lazy('admin')).kick(parse(rest));
    case 'leave': return (await lazy('admin')).leave();
    case 'limit': return (await lazy('admin')).limit(parse(rest));
    case 'service': return (await lazy('service')).service(rest);
    case 'hold': {
      const o = profiled(parse(rest), cfg); o.typed = ['hold', ...rest];
      if (o.notify) die('--notify works with dibs run');
      checkNames(o.res, cfg);
      simFlags(o, cfg);
      // --after waits outside the line, in Node.
      if (o.after && thin) { if (thin.inline) thin = null; else return thin.fat(); }
      o.thin = thin;
      return hold(o, cfg);
    }
    case 'release': return release(parse(rest));
    case 'when': { const o = profiled(parse(rest), cfg); checkNames(o.res, cfg); return when(o, cfg); }
    case 'why': return why(parse(rest), cfg);
    case 'mine': return mine(parse(rest), cfg);
    case 'jobs': return jobs(parse(rest), cfg);
    case 'who': return rest[0] === 'knows' ? (await lazy('route')).whoKnows(rest.slice(1)) : who(parse(rest), cfg);
    case 'yield': return yieldTo(parse(rest));
    case 'ask': return ask(rest, cfg);
    case 'requests': return requests(parse(rest));
    case 'port': return console.log(await freePort());
    case 'throttle': return (await lazy('cool')).throttle(parse(rest), cfg);
    case 'status': return status(parse(rest), cfg);
    case 'sims': { const o = parse(rest); return sims(o, o.res, cfg); }
    case 'pace': return pace(rest);
    case 'setup': { const o = parse(rest); return (await lazy('scratch')).setup(o.res, o); }
    case 'history': return (await lazy('history')).history(parse(rest), cfg);
    case 'stats': return (await lazy('stats')).stats(rest, cfg);
    case 'alerts': return (await lazy('alerts')).alerts(rest, cfg);
    case 'doctor': return (await lazy('doctor')).doctor(rest);
    case 'question': return question(rest, cfg);
    case 'questions': return questions(rest, cfg);
    case 'answer': return answer(rest);
    case 'hours': return hoursCmd(rest, cfg);
    case 'decide': return (await lazy('decisions')).decide(rest);
    case 'decisions': return (await lazy('decisions')).decisions(rest);
    case 'attention': return attentionCmd(rest, cfg);
    case 'rules': return (await lazy('rules')).rulesCmd(rest);
    case 'doors': return (await lazy('doors')).doors(rest);
    case 'people': return (await lazy('people')).peopleCmd(rest);
    case 'say': return say(rest);
    case 'progress': return (await lazy('progress')).post(rest);
    case 'web': return (await lazy('web')).web(rest);
    case 'pair': return (await lazy('web')).pair(rest);
    case 'connect': return (await lazy('connect')).connect(rest);
    case 'init': return (await lazy('notes')).init(rest);
    case 'relay': return (await lazy('relay')).relay(rest);
    case 'tell': return tell(rest);
    case 'poll': return poll(rest);
    case 'pending': return pending(rest);
    case 'on': return (await lazy('on')).on(rest);
    case 'off': return (await lazy('on')).off(rest);
    case 'open': return (await lazy('on')).open(rest);
    case 'brief': return (await lazy('brief')).brief(rest);
    case 'halt': return (await lazy('halt')).halt(rest);
    case 'handoff': return (await lazy('handoffs')).handoff(rest);
    case 'work': return (await lazy('work')).work(rest);
    case 'council': return (await lazy('council')).council(rest);
    case 'recap': return (await lazy('recap')).recap(rest);
    case 'trail': return (await lazy('trail')).trail(rest);
    case 'secret': return (await lazy('vault')).secret(rest);
    case 'spend': return (await lazy('spend')).spend(rest);
    case 'review': return (await lazy('reviews')).review(rest);
    case 'disk': return (await lazy('diskuse')).disk(rest);
    case 'env': return (await lazy('envs')).env(rest);
    case 'agents': return (await lazy('picture')).agents(rest);
    case 'threads': return threads(rest);
    case 'listen': return listen(rest);
    case 'project': return project(rest);
    case 'boost': return boost(rest, cfg);
    case 'pause': return pause(rest, cfg);
    case 'resume': return resume(rest);
    case 'stop': return stop(rest);
    case 'cap': return cap(rest);
    case 'later': return /^(help|-h|--help)$/.test(rest[0] || '') ? console.log(LATER_HELP) : later(rest, cfg, parse);
  }
}

// One of the CLI's read-only verbs, exactly as main() runs it, for the Mac app's
// reader. Anything else is refused: the reader never changes anything.
const COUNT = /^\d{1,5}$/;
async function readOne(argv) {
  const cfg = loadConfig();
  const [verb, ...rest] = argv;
  const only = (...want) => rest.length === want.length && want.every((w, i) => (w instanceof RegExp ? w.test(rest[i]) : w === rest[i]));
  if (verb === '--version' && !rest.length) return console.log(VERSION);
  if (verb === '--json' && !rest.length) return status(parse(argv), cfg);
  if (verb === 'jobs' && only('--json')) return jobs(parse(rest), cfg);
  if (verb === 'brief' && only('--json')) return (await lazy('brief')).brief(rest);
  if (verb === 'questions' && only('--json')) return questions(rest, cfg);
  if (verb === 'threads' && only('--json')) return threads(rest);
  if (verb === 'progress' && (only('--json') || only('--json', '-n', COUNT))) return (await lazy('progress')).post(rest);
  if (verb === 'later' && only('list', '--json')) return later(rest, cfg, parse);
  if (verb === 'work' && (only('list', '--json') || only('list', '--all', '--json'))) return (await lazy('work')).work(rest);
  if (verb === 'spend' && only('--json')) return (await lazy('spend')).spend(rest);
  if (verb === 'recap' && (only('--json') || only('--json', '--since', /^\d+[mhd]$/))) return (await lazy('recap')).recap(rest);
  if (verb === 'trail' && (only('--json') || only('--json', '--since', /^\d+[mhd]$/))) return (await lazy('trail')).trail(rest);
  if (verb === 'history' && only('--json', '--since', /^\d+[mhd]$/)) return (await lazy('history')).history(parse(rest), cfg);
  if (verb === 'stats' && rest[0] === '--json' && (only('--json', '--since', /^\d+[mhd]$/) || only('--json', '--since', /^\d+[mhd]$/, '--agent', /^[^-]/)))
    return (await lazy('stats')).stats(rest, cfg);
  if (verb === 'guard' && only('status', '--json')) return (await lazy('guard')).guard(rest);
  if (verb === 'pace' && only('--json')) return pace(rest);
  if (verb === 'rules' && only('--json')) return (await lazy('rules')).rulesCmd(rest);
  if (verb === 'attention' && only('--json')) return attentionCmd(rest, cfg);
  if (verb === 'env' && only('--all', '--json')) return (await lazy('envs')).env(rest);
  if (verb === 'pair' && only('--list')) return (await lazy('web')).pair(rest);
  if (verb === 'connect' && only('--accounts', '--json')) return (await lazy('connect')).connect(rest);
  if (verb === 'service' && rest[0] === 'status' && rest.slice(1).every(k => /^[a-z]+$/.test(k))) return (await lazy('service')).service(rest);
  if (verb === 'sims' && only('--json')) { const o = parse(rest); return sims(o, o.res, cfg); }
  die(`the app's reader answers only the read-only verbs, not dibs ${argv.join(' ')}`, 2);
}

// A crash gets a code of its own (70, EX_SOFTWARE), never one an agent reads as
// "nothing matched" (1) or as its command's own failure.
const CRASHED = 70;
const crash = e => die(`dibs itself crashed (a bug in dibs, not in your command; exit ${CRASHED}). Report it: dibs ask "..."\n${e?.stack || String(e)}`, CRASHED);
// A full disk is no bug: say what to do, with the exit code agents know (74), not a stack.
// A lock dibs can't take over (src/lock.mjs LockBroken) is no bug either: the message names what to remove.
const fail = e => (noSpace(e) ? die(fullDisk(e), 74) : e?.code === 'ELOCKBROKEN' ? die(e.message, 75) : crash(e));
process.on('uncaughtException', fail);
// A caller that stops reading (a `| head`, a closed terminal, a tool call that gave up) closes our
// stdout or stderr. That's no bug, and the job dibs runs must go on and keep its exit code: from then
// on dibs says nothing on that stream. On 2026-11-11 a run whose stderr reader went away crashed
// with EPIPE (exit 70) mid-wait, twice in 8 minutes.
for (const s of [process.stdout, process.stderr]) s.on('error', e => {
  if (e?.code !== 'EPIPE' && e?.code !== 'ERR_STREAM_DESTROYED') return fail(e);
  s.write = (_c, enc, cb) => { (typeof enc === 'function' ? enc : cb)?.(); return true; };
});

// A job lost on its way to or on another machine (76, 77) and dibs's own crash
// (70) go in the event log, so the person hears of them (src/alerts.mjs), not
// only the agent whose tool call ended.
let calledVerb = '';
// A crash's error and stack, so the record says which bug it was: the stack used to go only to the
// terminal or a service's log, and the 2026-11-10 broker crashes left no trace of theirs anywhere.
const SRC_FRAME = /\/((?:src|bin)\/[\w.]+:\d+)/;
const crashAt = text => {
  const [, error, ...frames] = text.split('\n');
  const where = frames.map(l => l.match(SRC_FRAME)?.[1]).find(Boolean);
  return error ? { error: error.slice(0, 300), ...(where && { where }), stack: frames.filter(l => /^\s+at /.test(l)).slice(0, 8).map(l => l.trim()).join('\n').slice(0, 1500) } : {};
};
// What a long-running dibs (a service, the broker, a listener) was doing when it gave up with 75.
// Plain runs and holds exit 75 every day when a wait runs out; that's no news.
const GAVE_UP = new Set(['throttle', 'worker', 'serve', 'web', 'relay', 'listen', '']);
const gaveUpAt = () => ({ where: lastDieAt.split('\n').slice(2).map(l => l.match(SRC_FRAME)?.[1]).filter(Boolean).slice(0, 4).join(' < ') });
process.on('exit', code => {
  if (code !== lastDieCode) return;
  const lost = (code === 76 || code === 77) && calledVerb === 'run';
  const gaveUp = code === 75 && GAVE_UP.has(calledVerb);
  if (code !== CRASHED && !lost && !gaveUp) return;
  try {
    event({ kind: code === CRASHED ? 'crash' : gaveUp ? 'gaveup' : 'lost', code, verb: calledVerb, who: identity().who,
      cmd: process.argv.slice(2).join(' ').slice(0, 160), why: lastDie.split('\n')[0].slice(0, 300),
      ...(code === CRASHED ? crashAt(lastDie) : gaveUp ? gaveUpAt() : {}) });
  } catch {}
});
main().catch(fail);
