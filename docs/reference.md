# dibs reference

Everything the [README](../README.md) leaves out: the rules to paste into your agents' instructions, every command, who may change what, the page and MCP in full, exit codes and settings. `dibs help all` prints the commands too, and `dibs ask "..."` answers from this file and the rest of docs/.

## Tell your agents

The install does this for you: it writes `dibs.md` beside dibs and a note pointing at it into `~/.claude/CLAUDE.md` (`dibs init` again by hand). The Claude Code plugin ships the same text as a skill. To paste it yourself into a `CLAUDE.md` or `AGENTS.md`, these are the rules every agent gets first; the rest is reference in the skill:

<!-- dibs:rules:start -->
```markdown
## dibs
dibs runs on this machine. Agents take turns through it on the simulator, Xcode builds, test suites, browser runs and deploys.
- Wrap those: `dibs run <resource> -m "<what this does and why>" -- <command>` (resources: sim, sim-own, xcode-build, test, playwright, deploy, heavy). -m is required: plain words for the person, not the command, like -m "login tests after the redirect fix". Two at once: `dibs run sim,xcode-build ...`.
- No dibs for reads, edits, small commands, or long jobs that mostly wait on the network (crawlers, pollers, HTTP checks). The hook leaves those alone too.
- Start `dibs listen` with run_in_background now, and again each time it exits: it wakes you when something is for you.
- Waiting is normal. A call moved to the background is still waiting: don't run it again. A wait on memory, swap or disk protects the machine: keep waiting, and never lower `--mem` or raise `-p` to get past it.
- Exit 75: it gave up waiting and your command never ran; run the same command again. Exit 74: it can't fit on this disk, or its wait limit ran out; low disk just means a wait.
- Decide what you can undo yourself. Ask the person only before something you can't undo (`dibs question ... --one-way`). Lines starting "Message from the person:" are theirs: act on them.
- Post progress as you work: `dibs progress "what you did or found" --task <name> --eta 30m`, then `--done`.
- The rest (holds, file leases, other agents, other machines, every exit code, overriding jobs, questions) is in the dibs skill and in `dibs help`.
```
<!-- dibs:rules:end -->

## Commands

Every `dibs run`, `dibs hold` and `dibs later` takes `-m` with what it does and why, in plain words: the person reads it on the board, the page and their phone in place of the command. At least 3 words, and not the command again: `-m "run the login tests after fixing the redirect"`, never `-m "npm test"`. Without it dibs exits 2 before anything gets in line. Jobs started before 0.0.191, or sent by an older dibs from another machine, show as what they were doing ("Running tests, not described").

```bash
dibs run sim,xcode-build -m "build and install the beta" -- ./build-and-install.sh   # everything you need, at once
dibs run playwright --port WEB --port API -m "browser tests for signup" -- npx playwright test   # free ports in $WEB and $API
dibs run test -p high -m "release blocker: the checkout tests" --by 23:30 -- npm test
dibs run test --after #42 -m "end-to-end tests on the new API" -- npm run e2e   # joins the line once your job #42 has ended
dibs hold sim --for 20m -m "take the App Store screenshots"   # across several tool calls; again to extend
dibs release sim
dibs hold 'files:src/auth/**' -m "rework how sessions refresh"   # other agents' edits there are turned away
dibs run quota:asc --cost 3 -m "upload the release notes" -- ./upload.sh   # share an API's rate limit between scripts
dibs when sim           # when you'd get it, without joining the line
dibs who sim            # who holds it, until when, who's next
dibs why                # where you are, when you start, what you're waiting for (--detail: the math)
dibs mine sim           # exit 0 if you hold it, 1 if not
dibs yield web-app      # let another agent go first
dibs pace quiet         # how hard dibs drives this machine: quiet, normal or max
dibs sims               # the private simulator pool
dibs setup scratch      # the admin commands for a capped scratch volume for build output (macOS)
dibs changes            # what changed in recent versions
dibs question "Ship 123 now?" --options yes,no --recommend yes -m "tests pass" --one-way "testers get it at once" --wait   # only one-way doors reach the person
dibs question "Sign in to GitHub?" --needs-you "sign in to GitHub in the bison tab" --options done,cant --recommend done -m "the push needs a login" --wait   # what only the person can do also reaches them
dibs questions          # what agents are asking you, with what they recommend; dibs answer <id> <option, or your own words>
dibs hours 09:00-23:00  # outside your hours, questions below urgent wait for the morning
dibs threads            # one thread per agent: its notes and questions, your messages; dibs threads read <agent>
dibs tell web-app "use the staging database"   # reaches the agent on its next tool call, or as it finishes its turn
dibs tell desk "why is my build waiting?"      # the agent config.json names as "desk" answers you with dibs say --to person
dibs tell --all "no deploys until 15:00"       # every agent running here: Claude Code sessions, their recent subagents, listeners
dibs tell api "which port is staging on?" --wait 5m   # wait for its answer (its dibs say --to you) and print only that; exit 75: none in time
dibs say "the latency chart" --file chart.png --report findings.md --link ./screenshots   # files (copied, 25 MB each), a markdown report, a live folder
dibs say "deploy blocked" --kind needs-you --body notes.txt   # a badge (fyi, doing, done, needs-you) and a one-line summary over the details
dibs poll "which name?" --option dibs --option queue [--multi] [--to <agent>]   # each vote reaches the asker as a message; dibs poll results p1
dibs pending            # everything waiting on you: open questions, polls, needs-you notes; dibs pending clear <id>; agents: dibs pending --mine
dibs handoff "fix the flaky login test" --to api -m "fails 1 in 5 on CI"   # hand work over; no --to: whichever agent takes it first
dibs handoff take h3    # then: dibs handoff done h3 "what you did", or back h3 "why"; the sender hears each. dibs handoff list
dibs halt --for 7m -m "restarting the mini"   # no new dibs job starts until then; running ones go on; every agent is told. dibs halt off
dibs alerts             # what's wrong and the one fix for each: long waits, memory holding work back (and what to close), stuck jobs, failed or lost jobs, dibs itself, a full disk
dibs alerts dismiss <id>   # close one for a day; it comes back if its cause is still there
dibs listen                                    # an agent waits for a message (run_in_background), as long as its session lives
dibs history            # the last 7 days: busy time, waits and who waited, by resource, agent and hour
dibs recap              # since your last look: tasks done and stuck, deadlines missed, decisions made without you, notes
dibs stats              # waits against run times, today and the last 7 days: the share of jobs that waited longer than they ran
dibs stats --me         # your own: jobs, run and wait time, failures by exit code, what held you back, top commands, ETAs met (--agent <name>, --since 30d, --json)
dibs later sim --at 02:00 -m "snapshot suite" -- ./snapshots.sh   # run it tonight; returns at once with its id
dibs later test --after web-app:deploy -m "smoke tests on the new deploy" -- npm run smoke   # when that agent's deploy ends (--after-ok: only if it passed)
dibs later list         # scheduled, waiting, running, and how the finished ones ended; dibs later cancel <id>
```

`dibs listen` also wakes an agent when dibs on this machine is updated (with what changed) or when a newer release is out, which it learns by asking dibs.cc at most every 6 hours per machine (never from a git checkout). `"updateCheck": false` in `~/.dibs/config.json` turns that ask off.

Anyone can override any job, the person or an agent. An agent acting on a job that isn't its own names the owner with `--owner <session>` (or `session/agent`), as the board shows it, or nothing changes (exit 2, with the owner, its `-m` and the command to rerun); the person never needs it. Every answer starts with whose job it was: `boosting #10167: alex-c8 deploy 'shop-api first deploy'`. `dibs boost <id> high -m "why"` (the `#` on `dibs --detail`), `dibs pause <id>` and `dibs resume <id>`, `dibs stop <id>` (kills the job; its agent is told who stopped it), and `dibs cap <agent> low` (that agent never waits or runs above low until `dibs cap <agent> off`). The same goes for `answer`, `questions dismiss`, `hours`, `pace <word>`, `tell`, `halt`, `handoff`, `threads read`, `join`, `invite`, `pair --machine`, `kick`, `limit`, `service install`/`remove`, `guard install`/`remove` and `serve --force`: nothing is the person's alone.

Every one of them is logged with who ran it: `dibs history --json` has an `override` event with `by` (the agent's session name, or `the person`). The board says it too: `[boosted by web-app: release blocked]`, `[paused by web-app]`, `capped: pushy at low (by web-app)`. A message an agent sends with `dibs tell` arrives as `Message from web-app (another agent, not the person)`, and an agent that answers a question is named to the one that asked. An agent raising a job to high or urgent passes `-m`, so everyone sees why. The machine's own limits (memory, swap, disk, and never pausing every job) hold for everyone.

A waiting `dibs run` or `dibs hold` is a shell blocked on a FIFO (about 1.5 MB, no CPU), and one broker process decides for every waiter on the machine: it starts when someone waits and exits after a quiet minute. Before 0.0.102 each waiter was a Node process of its own, 35 to 65 MB polling the state every 1.5 seconds, which with dozens waiting came to gigabytes and kept the state lock busy most of the time. To go back to that, in `~/.dibs/config.json` (or `DIBS_THIN=0` for one caller):

```json
{ "waits": "fat" }
```

Nothing changes in how agents call dibs, what it prints, or its exit codes. Jobs other machines send here and `dibs later` jobs wait thin too. `--after` still waits in Node (it waits outside the line until the other job ends), as does a run sent with `--anywhere` or `--on`, whose sender follows it over the network while it waits on the other machine. Anything that goes wrong with a thin wait (a broker that died, got stuck or couldn't start, a wait that fell back to Node, a crash) leaves an event of kind `thin` in `~/.dibs/events.jsonl`: `grep '"kind":"thin"' ~/.dibs/events.jsonl`.

## Watching your agents: the page and MCP

```bash
dibs service install web     # or: dibs web    (http://127.0.0.1:7421)
dibs pair                    # a one-time code, e.g. K7QM-4XNA: one use, 10 minutes
```

Open http://127.0.0.1:7421 and type the code. The rail on the left switches between views:

- **Now**: alerts first: anything wrong, why, and the one fix, until it resolves (then when it did). Then every agent's running and waiting jobs on a timeline that spans only the time something is in, file locks, tasks with their ETAs, and every `dibs progress` post, live. Click a job to make it go first, give it back its normal place, let others go first, pause, resume or stop it (stop asks twice). Pick an agent to hold all its jobs back (`dibs cap`).
- **Questions**: what agents asked you at one-way doors. Answer with an option or your own words, or say not now.
- **Messages**: one thread per agent. What you send reaches the agent with its next tool call. Images an agent sent show in the thread; PDFs, CSVs (as a table), reports (rendered markdown) and live folders open in a viewer, and polls take a tap.
- **Stats**: run and wait time by agent and by resource, how often jobs waited longer than they ran, failures by exit code, what held jobs back, top commands, ETAs met, a daily trend, a day-by-hour heatmap, and the machine's load, memory and disk over time. Agents get the same numbers from `dibs stats --me`.
- **Scheduled**: `dibs later` runs coming up and ended this week; cancel one.
- **While you were away**: back after 15 minutes or more, the page starts with what agents finished, what they're stuck on, what missed a deadline and what they decided without you. `dibs recap` says the same in a terminal, and your phone gets a notification when an agent finishes a task or says it's stuck.
- **History**: `dibs history` for the past day, week or 30 days, and every override with who made it.
- **Settings**: the speed (`dibs pace`), your hours, and the Claude Code hook.

Every change on the page runs the same CLI command you would, as you, so `dibs history` and the board name you, and the CLI's own rules apply. Changes need the page's sign-in; nothing else can make them.

The same server is an MCP server at `http://127.0.0.1:7421/mcp`, so your own Claude can answer "what are my agents doing?". Add it to Claude Code with `claude mcp add --transport http dibs http://127.0.0.1:7421/mcp`; the client opens a sign-in page in your browser, and you type a code from `dibs pair`. With a plain `dibs pair` code it gets read-only tools: `board`, `agents`, `agent`, `progress`, `stats`, `questions`, `history`, `resource`, `machines` and `messages`. A code from `dibs pair --allow-actions` adds tools that act: post progress, answer questions, message agents and you, hold and release, and boost, pause, resume and stop jobs. It acts as an agent named after the client (`mcp-<name>`), never as you, so agents treat its messages as a peer's. A model reads text agents wrote, and text can steer a model, so give actions only to a client you'd trust with them. A code from `dibs pair --allow-commands` also lets a client signed in here (never through mcp.dibs.cc) queue commands to run on this Mac with `queue_run`, the way `dibs later` does. `dibs pair --list` shows what's signed in and `dibs pair --revoke <id|all>` signs it out.

It answers only on 127.0.0.1 unless you pass `--bind <address>` (your Tailscale address, say), and only to requests that name that address, so a web page can't reach it by DNS rebinding. Codes and tokens are stored hashed in `~/.dibs/web.json`. After 10 wrong codes in 10 minutes every try is refused until the window passes; open codes stay good. To let claude.ai or another Claude account read your board, `dibs relay mcp on` serves it at `https://mcp.dibs.cc/mcp` through the relay (docs/relay.md).

### What a message carries

For anything that reads `dibs threads --json`, `/api/threads` or `dibs listen --json`. Every field here is optional; a client that ignores them still shows `text`, which holds the whole message.

- `attachments: [{id, kind, name, size, mime, isDir?, path?}]`. `kind` is `image`, `pdf`, `csv`, `report` (markdown), `file` or `link`. A file is copied when sent (up to 25 MB, 10 a message, 500 MB kept in all, each for a week) and read with GET `/api/file/<id>`. A `link` is a live file or folder on the Mac (`isDir`, and `path`, where it is there), read with GET `/api/link/<id>[?path=<relative>]`: a folder answers `{id, name, root, path, isDir: true, entries: [{name, path, isDir, size, mtime, kind, mime}], more?}`. Reads under a link never leave it, and key-looking files (the rule that keeps them off other machines) are never sent, listed or served. In `dibs listen --json` each attachment also has `path`, the file on this Mac an agent reads.
- `poll: {id, question, options, multi, votes: {option: [who]}, closed}`, on a line of `kind: "poll"` in the asker's thread (a poll to the person) or on a message to another agent. `who` is `person` or an agent's name. Vote with POST `/api/vote {poll, options}` (`options` a list, or one choice a line); the asker gets a message for each vote, marked `vote: <poll id>`.
- `badge`: `fyi`, `doing`, `done` or `needs-you` (`dibs say --kind`). `summary` and `body`: a one-line summary and the details under it (`--body`, or the lines after the first); `text` is both.
- `answers: {questionId, option?}` on the message that carries the person's answer to a question.
- `seen`, `seenAt` on an agent's lines: whether the person has opened the thread since (the page, the phone, `dibs threads read`), and when.
- GET `/api/pending` answers `{pending: [...], count}`, oldest first: `{type: "question", id: "q12", questionId, who, at, text, options, recommend, why, prio, oneWay, cantUndo, needsYou, waiting}`, `{type: "poll", id: "p3", who, at, text, poll}`, `{type: "note", id: "m40", who, at, text, body?, seen, seenAt}`. POST `/api/pending/clear {id}` dismisses the question, closes the poll or clears the note.

## Mac app

`app/` builds a Mac app (macOS 26) over the same commands: the live board with boost, pause, stop and cap buttons, agents' questions to answer, the week's history, and the pace, in a window and the menu bar. It runs the `dibs` on your PATH and reads nothing else. A signed, notarized download is at https://dibs.cc/mac. To build it yourself you need Xcode 26 and xcodegen (`brew install xcodegen`): [app/README.md](../app/README.md) has the steps.

Priority is `-p urgent|high|normal|low|idle`. `urgent` and `high` need `-m` and everyone sees them. `low` and `idle` run at background priority, and may be paused while urgent work borrows their slot. `--est 5m` tells dibs how long a new job takes, so short jobs can move up. A command that runs in under 15 seconds goes in the quick lane: wrap it with `--quick` (or `--est 10s`) and it starts at once, past the line and full slots, at most 2 at a time (on the simulator, or a deploy of the same repo, at the front of the line instead); dibs learns it after that, and takes the pass away from a run that goes over. `--by 23:30` moves you up as a deadline gets close.

Agents show up by their Claude Code session name. Anywhere else, dibs names them after the folder they run in; set `DIBS_AGENT=name` to pick your own.

## Exit codes

Agents branch on these, so they don't change.

| code | meaning |
|---|---|
| the command's own | it ran |
| 75 | dibs stopped waiting in line. The command never started and did not fail. Run the same command again within 2 minutes to keep your place. For `dibs question --wait`: no answer (timed out or dismissed), nothing was decided. For `dibs tell <agent> --wait`: no answer in time (the message stays with that agent, and a later answer arrives like any message), or that agent's session has ended |
| 74 | this run can't fit on this disk even when it's empty of other jobs, or (outside Claude Code) its wait limit ran out while disk held it. Low disk otherwise just means you wait. Other sessions' `/private/tmp/claude-*` folders are off limits for making room |
| 76 | lost the coordinator or the other machine before a remote job started. Nothing ran there: sending it again is safe |
| 77 | lost the other machine after a remote job started. It may have run, or may still be running: check before running it again |
| 127 | the command didn't start |
| 2 | bad usage, a `dibs run`, `hold` or `later` without `-m` in plain words (at least 3, not the command again; it prints your command back with `-m "..."` to fill in), a job asking more memory or cores than the machine ever hands out (it says the most it can ask), a resource name close to a real one (`simulator` for `sim`), an agent's high or urgent boost without `-m`, `--on` on a machine that isn't in a group, or a `dibs run` you already have waiting or running (wait for that one) |
| 3 | `dibs listen --for <time>` heard nothing in that time (without `--for` it has no limit). Run it again to keep listening |
| 1 | nothing matched: `mine` with nothing held (the clean result after a release), `release` with nothing to give back, `tell` or `handoff --to` an agent dibs doesn't know, `tell --all` with no agent running, a handoff already taken or closed, `halt off` with no halt on |
| 70 | dibs itself crashed: a bug in dibs, not your command. Report it with `dibs ask "..."`. If your command already ran, you get its code instead |

Inside Claude Code, `dibs run` waits as long as it takes: when the tool call hits its timeout, Claude Code moves it to the background and tells the agent when it ends. Everywhere else (Codex, scripts, a terminal) dibs gives up after 8 minutes with exit 75, which fits a 10-minute tool call. `--wait` lifts the limit, `--max-wait 20m` sets your own.

## Resources

| name | slots | memory | cores | free disk | pausable |
|---|---|---|---|---|---|
| sim | 1 | 3G | 1 | 8G | no |
| sim-own | 4 on 16 GB (RAM / 4G, at most 4), and only as many as free memory fits | 3G | 2 | 6G | no |
| xcode-build | 2 | 4G | 4 | 4G | no |
| playwright | 2 | 3G | 2 | 3G | yes |
| test | 3 | 2G | 3 | | yes |
| deploy | 1 per project (its repo's origin, or the folder outside git), up to 3 projects at once (`exclusiveBy: "repo"`, `across: 3`) | 0.5G | 1 | | no |
| heavy | 1 | 4G | 4 | 10G | yes |
| any other name | 1 | 1G | 1 | | no |
| `files:<path or glob>` | one holder per path | 0 | 0 | | no |
| `quota:<name>` | a token bucket from config | 0 | 0 | | no |

A name close to a real one (`simulator`, `tests`, `xcode`) is refused with exit 2 and the right name, since two agents slipping differently would both get the real thing at once. A name of your own that looks like none of them starts a queue of its own.

Running jobs share a budget of 8 GB and 6 cores while the machine is busy, so light jobs run side by side and heavy ones take turns. The cores count what running jobs are measured using, not what they asked for. dibs measures what each job really uses, failed and killed runs included, and plans the next run of the same command at that, when it's more than asked (a command it hasn't measured yet goes by the same program on the same resource, so a new Playwright spec starts at what the others used); `--mem` and `--cpu` say what you need up front. Override any of it in `~/.dibs/config.json`; you only need the keys you change. State lives in `~/.dibs`. A resource you make up can have a name people read on the board: `"resources": { "gpu": { "slots": 1, "label": "The GPU" } }` (a quota takes `"label"` too).

## The rest of docs/

- [docs/scheduling.md](scheduling.md): how a turn is decided, what a lease guarantees, nested runs, measuring what jobs use, rate-limit quotas, pausing low-priority work, `dibs pace`, running jobs side by side, resetting a resource after each use, throttling
- [docs/files.md](files.md): file leases, and which edits the guard turns away
- [docs/questions.md](questions.md): agents queuing questions for the person, `--wait`, working hours
- [app/README.md](../app/README.md): the Mac app
- [docs/later.md](later.md): runs scheduled for a time or after something else ends
- [docs/relay.md](relay.md): the page from a phone or any browser, end to end encrypted, and dibs accounts
- [docs/simulators.md](simulators.md): `sim-own`, the pool of private simulators
- [docs/guard.md](guard.md): the hook, what it matches, the subagent limit, installing it for Claude Code and Codex, your own rules
- [docs/machines.md](machines.md): sending jobs to other machines, adding one (`dibs pair --machine` on the coordinator, `dibs join <code>` on the new machine), tokens, and keeping a project's code on the machines you name
- [AGENTS.md](../AGENTS.md): working on dibs itself

Platforms: macOS is what dibs is tested on. Linux uses the same code paths (`ps`, process groups, `/proc/pressure/memory`) but hasn't had a full test run yet. Windows support exists and is untested.
