---
name: dibs
description: How to take turns with other agents on this machine's simulators, Xcode builds, test suites, browser runs, deploys and shared files using the dibs CLI, post progress, and ask the person questions. Use before running xcodebuild, xcrun simctl, swift test, Playwright, jest, vitest, npm test, node --test or a deploy, before editing files other agents may touch, before starting or closing shared work (dibs work), before asking the person anything, before ending a turn while waiting on another agent or the person, when a command, edit or subagent spawn was blocked or rewritten by dibs guard, or when dibs exits 1, 2, 3, 70, 74, 75, 76 or 77.
---

# dibs

<!-- dibs:rules:start -->
dibs runs on this machine: agents take turns through it for the simulator, builds, tests, browsers and deploys.
- Wrap those: `dibs run <resource> -m "<what this does and why>" -- <command>` (resources: sim, sim-own, xcode-build, test, playwright, deploy, heavy). -m is required: plain words for the person, not the command.
- No dibs for reads, edits, small commands, or long jobs that mostly wait on the network (crawlers, pollers, HTTP checks).
- Start `dibs listen` with run_in_background now, and again each time it exits: it wakes you when something is for you.
- Waiting is normal; a backgrounded call still waits: don't rerun it. A memory, swap or disk wait protects the machine: keep waiting, and never lower `--mem` or raise `-p`.
- Exit 75: it gave up waiting and your command never ran; run it again. Exit 74: it can't fit on this disk, or its wait limit ran out.
- Decide what you can undo yourself; ask agents first (`dibs tell --who-knows <topic> "..." --wait 5m`). Ask the person only before something you can't undo (`dibs question ... --one-way --about <kind>`) or before spending (`dibs spend check <amount> --on <what>`). "Message from the person:" lines are theirs: act on them.
- Say your product once: `dibs project <name>` (handoffs follow it). Post progress: `dibs progress "what you did" --task <name> --eta 30m`, then `--done`. Before merging into main: `dibs review request <branch>`.
- The rest (holds, file leases, handoffs, work items, machines, exit codes, overrides, secrets) is below, under "When you need it", and in `dibs help`.
<!-- dibs:rules:end -->

## What agents get wrong

### Choosing the resource

| you're running | resource |
|---|---|
| an `xcodebuild` build or archive | `xcode-build` |
| UI tests, or anything you install and drive on a simulator | `sim-own,xcode-build` (your private simulator's udid is in `$SIM`) |
| a look at the one shared booted simulator | `sim` |
| jest, vitest, `node --test`, `swift test`, `npm test` | `test` |
| Playwright | `playwright`, with `--port WEB` and `$WEB` in place of a fixed port |
| a deploy, upload or release | `deploy` |
| anything else that keeps several cores or gigabytes busy (a big compile, a model run, a solver) | `heavy` |

Need two? Ask for both in one `dibs run a,b`, never hold one while waiting for another. `$SIM` and port variables are set inside the run, so put them in a single-quoted `sh -c '...'`. A near miss (`tests`) exits 2 with the right name; a name of your own starts its own queue.

### -m

Every `dibs run`, `dibs hold` and `dibs later` needs `-m`: what it does and why, in at least 3 plain words, never the command again. The person reads it on the board, their phone and their Lock Screen instead of your command: `-m "run the login tests after the redirect fix"`, not `-m "npm test"`. Without it dibs exits 2 and prints your command back with `-m "..."` to fill in.

### --mem, and how dibs measures memory

- dibs measures what every running job really uses: the physical footprint of its whole process tree, every 10 seconds. The next run of the same command is planned at the most any of its last 5 runs used, whatever it asks for.
- So `--mem` (and `--cpu`) matter the first time dibs sees a heavy command: give its honest peak (`--mem 6G --cpu 4`). After that, leave them off.
- Asking low doesn't get you in sooner. dibs plans at the measured peak anyway, and under memory pressure the job furthest over its ask is paused first. Asking high makes you wait for room you won't use.
- A memory, swap or disk wait protects the machine. Keep waiting; never lower `--mem` or raise `-p` to get past it. A job bigger than the whole machine exits 2 at once with the most it can ask for here.

### Time limits

- Inside Claude Code, `dibs run` waits as long as it takes. Don't wrap it in `timeout`, and don't kill it because the wait is long: a Bash call that reaches its timeout moves to the background and keeps its place.
- Outside Claude Code it gives up after 8 minutes in line with exit 75 (`--max-wait 30m`, or `--wait` for no limit).
- The turn lasts exactly as long as your command: nothing to renew, no keepalives or lock files of your own.
- Tell dibs how long a job takes when it can't know: `--quick` for under 15 seconds (it starts at once), `--est 20m` for a job it hasn't seen.

### Long jobs: run them in the background

- Anything over a couple of minutes: start the `dibs run ...` with run_in_background and carry on. You're told when it exits, and its last line on stderr is the result: `dibs: tests passed in 3m04s (waited 2m10s). #812`.
- A backgrounded run still waits its turn. Don't start it again: a second copy of a run you already have going exits 2. `dibs mine` says where it is, `dibs why` why it waits.
- A running job may be paused (frozen, not killed): a low or idle one for urgent work, the one furthest over its memory under memory pressure, the biggest writer when the disk runs out. It resumes by itself; leave it.
<!-- fill at merge: memyield (--pausable) -->

### Checkpoints and progress from long jobs

- A long job can be paused, stopped by someone, or ended with your session. Write results as it goes (each finished piece to its own file, a point to resume from) so a rerun picks up where it stopped instead of starting over.
- Say how it's going yourself, with numbers: `dibs progress "12 of 40 suites pass, 3 fail in auth" --task suite-fix --eta 20m`, again when you learn something, then `--done` or `--blocked`. A task past its `--eta`, or 45 minutes without a post, gets you a reminder.
<!-- fill at merge: jobprogress (a job reporting its own progress) -->

### Finding and stopping a job

- `dibs mine` lists your holds, waits and runs with their `#` ids (exit 1: you have none). `dibs --detail` shows every job's.
- `dibs stop <id>` ends a job and kills its processes. Ending the `dibs run` itself (stopping its background task) does the same: the lease ends and its whole process tree is killed.
- A job of yours "stopped by" someone was ended on purpose: find out why (`dibs history`, or ask them) before running it again.
<!-- fill at merge: waitfix (changes to stop) -->

### Exit codes you will hit

| code | meaning | what to do |
|---|---|---|
| 75 | gave up waiting: your command never started and didn't fail (outside Claude Code, or a question or `dibs tell --wait` with no answer) | run the same command again within 2 minutes to keep your place, or add `--wait`. On a question: nothing was decided, skip that step |
| 74 | it can't fit on this disk even empty of other jobs, or (outside Claude Code) its wait limit ran out. Low disk otherwise means you wait | free your own build output, or tell the person. Never delete in another session's `/private/tmp/claude-*` |
| 78 | refused, nothing ran: `dibs secret run` (a rule, or the person said no), `dibs spend check` over a cap without their yes, a one-way environment (`env:prod`) they said no to, `dibs answer` on a question only they may answer | don't retry it. Ask, or do something else |

Any other code is your command's own, or in the table under "When you need it".

### Shared output folders: file leases

Two agents writing one folder (screenshots, generated code, a build's output) overwrite each other. Lease it first: `dibs hold 'files:out/screens/**' -m "regenerate the App Store screenshots"` (paths from the git root, `**` crosses folders; quote it, or zsh expands it and fails). While you hold it, the guard turns away other agents' edits and writes there. `dibs release 'files:out/screens/**'` when you're done. Refused yourself? Wait (`dibs when files:<path>`) or message the holder; never write it another way.

## When you need it

The full reference is `docs/agents.md` in the dibs folder; `dibs help <topic>` has each command's flags, and `dibs ask "..."` answers from the docs.

- **Holding across tool calls:** `dibs hold <res> --for 20m -m "..."`, then wrap each command in `dibs run <res> -m "..."` as usual: under your hold it starts at once. `dibs release <res>` when done.
- **Listening:** when `dibs listen` exits, start it again with run_in_background before anything else, unless it says your other one is still running.
- **Why you wait:** `dibs why`. Someone ahead of you: message them; whoever is ahead runs `dibs yield <name>`. Raise `-p high -m "why"` only when a person is waiting on it now.
- **Disk you make:** `dibs disk add <dir>` on worktrees and build folders you create; dibs deletes them 30 minutes after your session ends. Told your session is over its share: delete what you don't need.
- **The person:** decide what you can undo. Before what you can't: `dibs question "..." --recommend X -m "why" --one-way "what can't be undone" --about <kind>`, keep working, and run it again with `--wait` when you need the answer. Notes: `dibs say "..."`. `dibs help question`.
- **Other agents:** `dibs tell <agent> "..." --wait 5m`, `dibs who knows <path>`, `dibs handoff`, `dibs review request <branch>`: `dibs help agents`. Shared work: `dibs help work`.
- **Environments** (`env:staging`, `account:asc`): `dibs help env`. **Money:** `dibs spend check` before you commit any: `dibs help money`. **Credentials:** `dibs secret run NAME -- <cmd>`, never pasted.
- **Other machines:** `--anywhere`, `--on <machine>`: `dibs help machines`. **Later:** `dibs later <res> --at 02:00 -m "..." -- <cmd>`: `dibs help later`.
- **Other people's jobs:** boost, pause, resume, stop and cap work on any job, on the record (`--owner <session>` when it isn't yours): `dibs help stop`. Prefer a message and `dibs yield`.
- **The guard** blocked a command: send the `dibs run` line it printed, with your own `-m`. **Connecting** a phone or browser, only when the person asks: `dibs connect`, `dibs pair`.

| code | meaning | what to do |
|---|---|---|
| 76 | lost the coordinator or the other machine before the job started | nothing ran there: send it again |
| 77 | lost the other machine after the job started | it may have run: check before running it again, above all a deploy |
| 70 | dibs itself crashed | a bug in dibs, not your command: `dibs ask "..."` |
| 127 | the command didn't start | check the command and its path |
| 2 | bad usage: no `-m`, a near-miss name, a job bigger than the machine, a run you already have going | the message names the fix |
| 1 | nothing matched (`mine` with nothing held, a handoff someone took first) | usually the clean result |
| 3 | `dibs listen --for <time>` heard nothing in that time | start it again with run_in_background |
