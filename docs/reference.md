# dibs reference

Everything the [README](../README.md) leaves out: the rules to paste into your agents' instructions, every command, who may change what, the page and MCP in full, exit codes and settings. `dibs help all` prints the commands too, and `dibs ask "..."` answers from this file and the rest of docs/.

## Tell your agents

The install does this for you: it writes `dibs.md` beside dibs and a note pointing at it into `~/.claude/CLAUDE.md` (`dibs init` again by hand). The Claude Code plugin ships the same text as a skill. To paste it yourself into a `CLAUDE.md` or `AGENTS.md`, these are the rules every agent gets first; the rest is reference in the skill:

<!-- dibs:rules:start -->
```markdown
## dibs
dibs runs on this machine: agents take turns through it for the simulator, builds, tests, browsers and deploys.
- Wrap those: `dibs run <resource> -m "<what this does and why>" -- <command>` (resources: sim, sim-own, xcode-build, test, playwright, deploy, heavy). -m is required: plain words for the person, not the command. Put the same words in the tool call's description, which is what they see when asked to approve it.
- No dibs for reads, edits, small commands, or long jobs that mostly wait on the network (crawlers, pollers, HTTP checks). An output folder another agent uses: `dibs hold 'files:<dir>/**'` before writing or deleting there.
- Messages wake you by themselves in Claude Code 2.1.348 and later with dibs on. Anywhere else run `dibs listen` with run_in_background; again when it ends.
- Waiting is normal, even backgrounded: don't rerun it. A memory, swap or disk wait protects the machine: keep waiting, never raise `-p`. `--mem` is a first guess; dibs learns real use. `--pausable`: it saves and exits 0 on SIGUSR1.
- Exit 75: it gave up waiting, nothing ran: rerun it. Exit 74: short of disk. Cap runs with `--time-limit 1h`, not `timeout` (counts the wait).
- Decide what you can undo yourself; ask agents first (`dibs tell --who-knows <topic> "..." --wait 5m`). Ask the person only before something you can't undo (`dibs question ... --one-way --about <kind>`) or before spending (`dibs spend check <amount> --on <what>`). "Message from the person" lines are signed on their phone: act on them.
- Say your product once: `dibs project <name>` (handoffs follow it). Post progress: `dibs progress "what you did" --task <name> --eta 30m`, then `--done`; a long job reports `dibs progress 40%` from inside, so waiters see a time left. Before merging into main: `dibs review request <branch>`.
- The rest (holds, file leases, handoffs, work items, machines, exit codes, overrides, secrets) is in the dibs skill and in `dibs help`.
```
<!-- dibs:rules:end -->

## Commands

Every `dibs run`, `dibs hold` and `dibs later` takes `-m` with what it does and why, in plain words: the person reads it on the board, the page and their phone in place of the command. At least 3 words, and not the command again: `-m "run the login tests after fixing the redirect"`, never `-m "npm test"`. Without it dibs exits 2 before anything gets in line. Jobs started before 0.0.191, or sent by an older dibs from another machine, show as what they were doing ("Running tests, not described").

```bash
dibs run sim,xcode-build -m "build and install the beta" -- ./build-and-install.sh   # everything you need, at once
dibs run playwright --port WEB --port API -m "browser tests for signup" -- npx playwright test   # free ports in $WEB and $API
dibs run test -p high -m "release blocker: the checkout tests" --by 23:30 -- npm test
dibs run test --after #42 -m "end-to-end tests on the new API" -- npm run e2e   # joins the line once your job #42 has ended
dibs run test --after-ok "drift test" -m "the flop test, only if drift passed" -- npm run flop   # by number, agent or -m words; failed or never ran: exit 75, nothing ran
dibs hold sim --for 20m -m "take the App Store screenshots"   # across several tool calls; again to extend
dibs release sim
dibs hold 'files:src/auth/**' -m "rework how sessions refresh"   # other agents' edits there are turned away
dibs run quota:asc --cost 3 -m "upload the release notes" -- ./upload.sh   # share an API's rate limit between scripts
dibs run env:staging -m "deploy the web app to staging" -- ./deploy.sh staging   # one holder per project; hear what the last one left there first
dibs env staging left "deployed web@1a2b3c"             # say what you left there (during your turn, or just after)
dibs env [staging] [--all] [--json]                     # who has each environment now, and what each turn left
dibs jobs [--json]      # every job here, running, paused and waiting, and those that ended lately with their exit codes
dibs help json          # the --json layout (schema 1) every command that prints state follows: docs/json.md
dibs when sim           # when you'd get it, without joining the line
dibs who sim            # who holds it, until when, who's next
dibs why                # where you are, when you start, what you're waiting for (--detail: the math)
dibs mine sim           # exit 0 if you hold it, 1 if not
dibs yield web-app      # let another agent go first
dibs pace quiet         # how hard dibs drives this machine: quiet, normal or max
dibs pace --away off    # normal gives jobs more of a Mac while nobody's at it: this turns that off
dibs sims               # the private simulator pool
dibs setup scratch      # the admin commands for a capped scratch volume for build output (macOS)
dibs changes            # what changed in recent versions
dibs question "Ship 123 now?" --options yes,no --recommend yes -m "tests pass" --one-way "testers get it at once" --wait   # only one-way doors reach the person
dibs question "Sign in to GitHub?" --needs-you "sign in to GitHub in the bison tab" --options done,cant --recommend done -m "the push needs a login" --wait   # what only the person can do also reaches them
dibs questions          # what agents are asking you, with what they recommend; dibs answer <id> <option, or your own words>
dibs hours 09:00-23:00  # outside your hours, questions below urgent wait for the morning
dibs decide "use Postgres 16 for staging" -m "matches production"   # kept for this project; dibs question answers from it instead of asking again
dibs decisions --project --about "postgres"   # what's decided here, closest first; dibs decisions revoke <id> takes one back
dibs rules add --about testflight --answer yes   # a standing rule: every question asked --about testflight gets yes at once
dibs rules              # the rules, who set each and what each answered; dibs rules remove r1, dibs rules test "..." --about <kind>
dibs doors on           # opt-in, off by default: the guard turns away agents' commands that can't be undone until you say yes (docs/guard.md)
dibs attention 6        # your phone buzzes at most 6 times an hour (the default); past it only urgent questions do
dibs people add sam --user sam   # two or more people: questions go to each agent's owner, messages name who sent them (docs/questions.md)
dibs threads            # one thread per agent: its notes and questions, your messages; dibs threads read <agent>
dibs tell web-app "use the staging database"   # reaches the agent on its next tool call, or as it finishes its turn
dibs tell desk "why is my build waiting?"      # the agent config.json names as "desk" answers you with dibs say --to person
dibs tell --all "no deploys until 15:00"       # every agent running here: Claude Code sessions, their recent subagents, listeners
dibs tell api "which port is staging on?" --wait 5m   # wait for its answer (its dibs say --to you) and print only that; exit 75: none in time
dibs who knows src/payments                    # which agents edited, read, held, ran or posted about it lately, best first, and why; also words: dibs who knows "iOS build"
dibs tell --who-knows src/payments "why do refunds round down?" --wait 5m   # ask the best of them still running, no name needed; exit 1: nobody fits, nothing sent
dibs say "the latency chart" --file chart.png --report findings.md --link ./screenshots   # files (copied, 25 MB each), a markdown report, a live folder
dibs say "deploy blocked" --kind needs-you --body notes.txt   # a badge (fyi, doing, done, needs-you) and a one-line summary over the details
dibs poll "which name?" --option dibs --option queue [--multi] [--to <agent>]   # each vote reaches the asker as a message; dibs poll results p1
dibs pending            # everything waiting on you: open questions, polls, needs-you notes; dibs pending clear <id>; agents: dibs pending --mine
dibs handoff "fix the flaky login test" --to api -m "fails 1 in 5 on CI"   # hand work over; no --to: whichever agent takes it first
dibs handoff take w3    # then: dibs handoff done w3 "what you did", or back w3 "why"; the sender hears each. dibs handoff list
dibs handoff give w7 web-app   # an open handoff is that agent's to take; it hears it now. A session that ends mid-task leaves one (below)
dibs work               # shared work: who has what, what's blocked and why, what's done and its proof (progress tasks too)
dibs work add "fix the login test" --goal "passes 20 runs" --after w2 --files 'src/auth/**'   # any agent can claim it (--to <agent>: that one)
dibs work next          # claim the oldest item you can take (exit 1: none); dibs work claim w3 for that one
dibs work done w3 "what you did"   # closes it with proof dibs checked: your last passing dibs run since the claim, a commit made since (or --commit <sha>)
dibs review request fix-login -m "does the retry loop ever stop?"   # another agent running here reviews it: one that knows the area, never your session
dibs review approve r3 "bounded by the caller"   # or: dibs review changes r3 "what to change" (notes needed); its author hears it. dibs review list
dibs review check fix-login   # exit 0 if that commit has an approving review, 1 if not
dibs halt --for 7m -m "restarting the mini"   # no new dibs job starts until then; running ones go on; every agent is told. dibs halt off
dibs alerts             # what's wrong and the one fix for each: long waits, memory holding work back (and what to close), stuck jobs, failed or lost jobs, dibs itself, a full disk
dibs alerts dismiss <id>...   # close them for a day; it comes back if its cause is still there
dibs doctor             # every state file parses and no lease or waiter is left from a process that ended; puts right what it can, on the record (--check only looks, exit 1 if something needs it)
dibs listen                                    # an agent waits for a message (run_in_background), as long as its session lives
dibs listen --stream                           # never exits for a message: one line each, for Claude Code's Monitor tool
dibs history            # the last 7 days: busy time, waits and who waited, by resource, agent and hour
dibs recap              # since your last look: tasks done and stuck, agents that stopped mid-task, deadlines missed, decisions made without you, reviews agents gave, notes, spend, and what dibs saw agents ship
dibs trail --since 2h   # what agents did, as dibs saw it (not their words): commits, pushes, merges, tags, releases, pull requests, App Store Connect uploads, test suites, deploys
dibs spend check 50 --on apple-ads -m "holiday push"   # before committing money: exit 0 within every cap; past one the person decides (exit 78: they said no)
dibs spend 3.00 --on apple-ads -m "keyword bids"       # record it as you commit it; the project is the repo's unless --project
dibs spend hold 210 --on apple-ads -m "monthly budget" # about to commit it: counts against caps until dibs spend close <id>; pay against it with --against <id>
dibs spend cap 210 --on apple-ads --per month          # a cap per day or month on all spend, a category (--on), a project (--project) or both; off lifts it
dibs spend              # this month: caps, spend by project, agent and category, open holds, the latest entries (--json: amounts in cents)
dibs disk               # what fills the disk: the biggest folders, dibs's or not, who made each, whether it can go and how; then each session's share
dibs disk add <dir>     # a worktree or build folder you made: dibs deletes it 30 minutes after your session ends (dibs disk keep <dir> undoes)
dibs agents             # each agent in plain words: what it's for, what it needs from you, what blocks it, what it's doing, its plan, what its runs meant (--json: the page's /api/agents)
dibs stats              # waits against run times, today and the last 7 days: the share of jobs that waited longer than they ran
dibs stats --me         # your own: jobs, run and wait time, failures by exit code, what held you back, top commands, ETAs met (--agent <name>, --since 30d, --json)
dibs later sim --at 02:00 -m "snapshot suite" -- ./snapshots.sh   # run it tonight; returns at once with its id
dibs later test --after web-app:deploy -m "smoke tests on the new deploy" -- npm run smoke   # when that agent's deploy ends (--after-ok: only if it passed)
dibs later list         # scheduled, waiting, running, and how the finished ones ended; dibs later cancel <id>
```

`dibs listen` wakes an agent only for something it should hear: a message, an answer, a vote, work handed to it, or a notice it should act on (a job stuck while others wait, one paused under the disk floor). Progress reminders, disk notes above the floor and other notices that ask nothing urgent come with the agent's next tool call instead. It hands that over at once and ends its output with the line to start it again. `dibs listen --stream` never exits for a message: it prints each as one line and keeps listening, for a harness that turns output lines into notifications (Claude Code's Monitor tool). When dibs on this machine is updated, the listener carries on under the new code in the same process (the agent's next dibs command says what changed). A newer release on dibs.cc, which it learns by asking at most every 6 hours per machine (never from a git checkout), is said with the next thing that wakes it. `"updateCheck": false` in `~/.dibs/config.json` turns that ask off. A second `dibs listen` for the same agent waits behind the first instead of ending it.

```bash
dibs project shop-web      # an agent says which product it works on; handoffs and items for anyone go by it
dibs work pickup on        # offer open items to agents listening with nothing on, within their project (off by default)
dibs work add "fix login redirect" --no-pickup   # never offered; --project <name> for another project's backlog
```

Work outlives its session. Nothing tells dibs when a Claude Code session ends (a full context, a crash, a closed window), so it notices on a later look (the throttle service every minute, the relay connector, the page, `dibs listen`, `dibs handoff list`): a session with no live process whose transcript has been still for two minutes. If its last progress post wasn't `--done`, or it had taken a handoff or work item, dibs makes a handoff of its work, from that agent, holding what dibs knows: the folder and branch, uncommitted files and unpushed commits (git read only, with `--no-optional-locks`), the open task and its last posts, other open tasks, questions it asked that nobody answered, files it held leases on, what the trail saw it do, its session's title and what it was asked. An agent listening in the same repo (any worktree or clone of it) is offered it first, one with no open task of its own before a busy one; it hears it as a message from dibs, never the person's words. When nobody's listening there, or the one offered gives it back or leaves it for 10 minutes, the page shows it under Handoffs and your phone says `web-app stopped mid-task: login page. Pick it up?`. Give it to an agent (`dibs handoff give h7 web-app`, or the page) or drop it (`dibs handoff cancel h7`). A session that runs again takes its work back: the open handoff of it is dropped. Only work posted after dibs first looked on this machine counts, so turning it on doesn't dig up last week's sessions.

Anyone can override any job, the person or an agent, with no `--owner` (older callers may still pass it; it's ignored). Every answer starts with whose job it was: `boosting #10167: alex-c8 deploy 'shop-api first deploy'`. `dibs boost <id> high -m "why"` (the `#` beside every job on the board), `dibs pause <id>` and `dibs resume <id>`, and `dibs stop`: bare, it lists your running and waiting jobs with their numbers; `dibs stop <id> [<id> ...]` ends any job, anyone's (its agent is told who stopped it, and the history keeps it); `dibs stop <words>` ends your one job whose `-m` or command has those words (a session's main agent: its subagents' too; words never pick another agent's job); `dibs stop mine` ends all of yours. A number that already ended says how and when. And `dibs cap <agent> low` (that agent never waits or runs above low until `dibs cap <agent> off`). The same goes for `answer`, `questions dismiss`, `hours`, `pace <word>`, `tell`, `halt`, `handoff`, `threads read`, `review`, `join`, `invite`, `pair --machine`, `kick`, `limit`, `service install`/`remove`, `guard install`/`remove` and `serve --force`: nothing is the person's alone.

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

Open http://127.0.0.1:7421 and type the code. It opens on **Home**, for when you have ten agents and no time to read ten threads:

- **What needs you**: only what nobody else can do. Questions agents asked with `dibs question`, a question an agent ended its turn on in Claude Code and you haven't answered, a disk that's nearly full, a hold you set, or dibs itself being broken. You can answer on the card, and the agent gets it as a message. A failed test isn't here: its agent fixes it.
- **Latest from your agents**: the ones you started, each with the last thing it told you when it ended a turn. Agents they started sit folded under them. In T3 Code that works across threads: the guard hook notes each session's thread id (`~/.dibs/t3threads.json`), and a thread another agent opened names that agent's in its first prompt.
- **Finished**: the last few things your agents marked done, since you last looked.

One place decides all of that (`src/brief.mjs`), and every screen shows its list: this page and app.dibs.cc (`/api/brief`), plain `dibs` and `dibs pending` in your own terminal, your phone's notifications, the Mac and iPhone apps, and Claude (the `brief` MCP tool). Hide something on one and it's gone from all of them. `dibs brief --json` has it for scripts; `dibs board` is every job.

 Beside it are **Messages**, **Jobs** and **Settings**. Jobs has the other views as tabs across the top, and leaves out the ones with nothing in them:

- **Jobs**: problems first, one for each cause, in plain words: a full disk with the jobs it holds back under it, jobs that have waited long, one that looks stuck. Failed runs their agents still have to fix are folded. (`dibs alerts` has the same, one for each job, with the command that fixes it.) Then every agent's running and waiting jobs on a timeline that spans only the time something is in, file locks, tasks with their ETAs, and every `dibs progress` post, live. Click a job to make it go first, give it back its normal place, let others go first, pause, resume or stop it (stop asks twice). Pick an agent to hold all its jobs back (`dibs cap`).
- **Questions**: what agents asked you at one-way doors. Answer with an option or your own words, or say not now.
- **Messages**: one thread per agent. What you send reaches the agent with its next tool call. Images an agent sent show in the thread; PDFs, CSVs (as a table), reports (rendered markdown) and live folders open in a viewer, and polls take a tap.
- **Handoffs** (on Jobs): work agents handed each other, and work a session left unfinished when it ended, with what dibs knows of it. Give it to an agent or drop it.
- **Stats**: run and wait time by agent and by resource, how often jobs waited longer than they ran, failures by exit code, what held jobs back, top commands, ETAs met, a daily trend, a day-by-hour heatmap, and the machine's load, memory and disk over time. Agents get the same numbers from `dibs stats --me`.
- **Scheduled**: `dibs later` runs coming up and ended this week; cancel one.
- **Work**: every work item and handoff in flight: who has it, what's blocked and why, what nobody has claimed, and what closed lately as `done, proved by: suite passed 12:04, commit 1a2b3c4` or `done, no proof` (in red). Proof is only what dibs checked itself: the agent's last passing `dibs run` since it claimed the item, and a commit git has. A URL or build number the agent names is shown as its word. `/api/work` has every item with its log and proof.
- **While you were away**: back after 15 minutes or more, Jobs starts with what agents finished, what they're stuck on, what missed a deadline and what they decided without you. `dibs recap` says the same in a terminal, and your phone gets a notification when an agent finishes a task or says it's stuck, or when dibs sees one merge into main, tag a version, publish a release or upload a build.
- **Seen by dibs**: each agent's commits, merges, tags, releases, pull requests, uploads to App Store Connect, test suites and deploys, kept by dibs whether or not the agent posts progress, on the Progress view and in the agent's thread. The guard hook notes each attempt before it runs; dibs shows it only once the repo's reflog or the agent's transcript says it happened, and suites and deploys come from `dibs run`'s own record (with the `-m` you gave). It's always labelled as dibs's record, never as the agent's words. `"guard": { "trail": false }` in `~/.dibs/config.json` turns the noting off.
- **History**: `dibs history` for the past day, week or 30 days, and every override with who made it.
- **Settings**: the speed (`dibs pace`), your hours, the phone's notification cap (`dibs attention`), your standing rules (to see and remove), and the Claude Code hook.

Every change on the page runs the same CLI command you would, as you, so `dibs history` and the board name you, and the CLI's own rules apply. Changes need the page's sign-in; nothing else can make them.

The same server is an MCP server at `http://127.0.0.1:7421/mcp`, so your own Claude can answer "what are my agents doing?". Add it to Claude Code with `claude mcp add --transport http dibs http://127.0.0.1:7421/mcp`; the client opens a sign-in page in your browser, and you type a code from `dibs pair`. With a plain `dibs pair` code it gets read-only tools: `brief` (what needs you and how your agents are doing), `board`, `agents`, `agent`, `progress`, `stats`, `questions`, `history`, `resource`, `machines`, `messages` and `work`. A code from `dibs pair --allow-actions` adds tools that act: post progress, answer questions, message agents and you, hold and release, and boost, pause, resume and stop jobs. It acts as an agent named after the client (`mcp-<name>`), never as you, so agents treat its messages as a peer's. A model reads text agents wrote, and text can steer a model, so give actions only to a client you'd trust with them. A code from `dibs pair --allow-commands` also lets a client signed in here (never through mcp.dibs.cc) queue commands to run on this Mac with `queue_run`, the way `dibs later` does. `dibs pair --list` shows what's signed in and `dibs pair --revoke <id|all>` signs it out.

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

`app/` builds a Mac app (macOS 26): your page in a window of its own, with what needs you in the menu bar and in notifications you can answer in place. It runs the `dibs` on your PATH and shows the page `dibs web` serves on this Mac. A signed, notarized download is at https://dibs.cc/mac. To build it yourself you need Xcode 26 and xcodegen (`brew install xcodegen`): [app/README.md](../app/README.md) has the steps.

Priority is `-p urgent|high|normal|low|idle`. `urgent` and `high` need `-m` and everyone sees them. `low` and `idle` run at background priority, and may be paused while urgent work borrows their slot. On macOS background priority (`taskpolicy -b`, PRIO_DARWIN_BG) throttles the job's disk and any network connection it opens, not only its CPU, so run uploads, downloads and deploys at `-p normal`. `--est 5m` tells dibs how long a new job takes, so short jobs can move up. A command that runs in under 15 seconds goes in the quick lane: wrap it with `--quick` (or `--est 10s`) and it starts at once, past the line and full slots, at most 2 at a time (on the simulator, or a deploy of the same repo, at the front of the line instead); dibs learns it after that, and takes the pass away from a run that goes over. `--by 23:30` moves you up as a deadline gets close.

A long job can say how far along it is: `dibs progress 40%` or `dibs progress 1200/9000 "flops solved"` from inside it (dibs run sets `DIBS_LEASE` in the job), or `dibs progress 40% --job <id>` from outside. Without that, dibs reads progress lines in the job's output when it goes to a file, as Claude Code's tool calls and background tasks do (`[ 40%]`, `[12/300]`, tqdm bars, `Progress: 40%`), from the file, without piping the output through dibs. The board, `dibs why`, the wait lines, the page and the phone then say "40% done, about 2 hr left", from the job's own rate. A job whose rate falls under a quarter of its earlier rate (judged over at least 30 minutes), or that runs three times as long as the same command's usual (the middle of at least 3 finished runs, and 30 minutes past it), is an alert that names its agent, what it does and who waits behind it, and its agent hears once. dibs never stops it.

`--pausable` on `dibs run` says the job is safe to pause, or to stop at its next checkpoint. dibs never stops a job without it (low and idle work on a pausable resource still pauses for urgent work, as before). With it, a waiter that's urgent or high may make it yield if it's lower priority, and a waiter that has waited 20 minutes may make it yield if it's the same priority or lower. For a full slot, dibs pauses it (SIGSTOP) and continues it when that job ends. For memory, pausing frees nothing, so dibs sends its process group SIGUSR1 (`$DIBS_CHECKPOINT_SIGNAL`; `$DIBS_PAUSABLE` is 1): save your progress and exit 0. Its `dibs run` then puts it back in line right behind the job it made room for and runs the same command again, which should pick up from the checkpoint. A job that hasn't exited 2 minutes after the signal is ended and put back in line anyway. Every yield is in `dibs history` (who stepped aside, for whom, why, after how long), in `dibs why` for both agents, and on the board while it's under way.

The disk floor is `minDisk` (5 GB), and while the machine swaps it's `minDisk` plus `swapRoom` (8 GB), so swap has room to grow. Every message that names the floor names both.

Agents show up by their Claude Code session name. Anywhere else, dibs names them after the folder they run in; set `DIBS_AGENT=name` to pick your own.

## Secrets

```bash
dibs secret set ASC_KEY                     # type it (not shown), pipe it in, or --file path; never on the command line
dibs secret run ASC_KEY -- ./upload.sh      # $ASC_KEY set for this one command; its output comes back with the value blanked
dibs secret rules ASC_KEY --projects poker --ask each   # who may use it and when you're asked (default: once per session)
dibs secret list | log | revoke ASC_KEY
```

Only you approve a use and loosen the rules; agents may store, tighten and revoke. The guard turns away commands and edits that hold a stored value. Threat model and details: [secrets.md](secrets.md).

## Exit codes

Agents branch on these, so they don't change.

| code | meaning |
|---|---|
| the command's own | it ran |
| 75 | dibs stopped waiting in line. The command never started and did not fail. Run the same command again within 2 minutes to keep your place. With `--after` or `--after-ok`: the job it waited on never ran, or (`--after-ok`) failed, so nothing ran; see to that job first. For `dibs question --wait`: no answer (timed out or dismissed), nothing was decided. For `dibs tell <agent> --wait`: no answer in time (the message stays with that agent, and a later answer arrives like any message), or that agent's session has ended |
| 74 | this run can't fit on this disk even when it's empty of other jobs, or (outside Claude Code) its wait limit ran out while disk held it. Low disk otherwise just means you wait. Other sessions' `/private/tmp/claude-*` folders are off limits for making room |
| 76 | lost the coordinator or the other machine before a remote job started. Nothing ran there: sending it again is safe |
| 77 | lost the other machine after a remote job started. It may have run, or may still be running: check before running it again |
| 78 | refused, nothing ran. `dibs secret run`: a secret's rule, the person said no, or an agent answered instead of the person. `dibs spend check`: the amount goes over a spend cap and the person answered anything but yes (only the person can answer it: an agent's `dibs answer` is turned away); don't spend it, and the answer is on stdout. A one-way environment (`env:prod`): the person said no; don't run it again unless they say otherwise. `dibs answer` on a question only the person (or the one `--for` names) may answer: nothing was answered, it stays open for them |
| 124 | the command ran past its `--time-limit` and dibs stopped it (SIGTERM, then SIGKILL 5 s later). The limit counts from when the command started, never the wait in line or time dibs kept it paused |
| 127 | the command didn't start |
| 2 | bad usage, a `dibs run`, `hold` or `later` without `-m` in plain words (at least 3, not the command again; it prints your command back with `-m "..."` to fill in), a job asking more memory or cores than the machine ever hands out (it says the most it can ask), a resource name close to a real one (`simulator` for `sim`), an environment the project doesn't name in its `.dibs.json` (`env:stagin`: it says the closest), an agent's high or urgent boost without `-m`, `--on` on a machine that isn't in a group, or a `dibs run` you already have waiting or running (wait for that one) |
| 3 | `dibs listen --for <time>` heard nothing in that time (without `--for` it has no limit). Run it again to keep listening |
| 1 | nothing matched: `mine` with nothing held (the clean result after a release), `release` with nothing to give back, `tell` or `handoff --to` an agent dibs doesn't know, `tell --all` with no agent running, `who knows` or `tell --who-knows` with no agent that fits (nothing sent), a handoff or work item already taken or closed, `dibs work next` with nothing free, `dibs work done --commit` naming a commit git doesn't have, `halt off` with no halt on, `review check` on a commit nobody approved, `review approve` on your own request |
| 70 | dibs itself crashed: a bug in dibs, not your command. Report it with `dibs ask "..."`. If your command already ran, you get its code instead |

Inside Claude Code, `dibs run` waits as long as it takes: when the tool call hits its timeout, Claude Code moves it to the background and tells the agent when it ends. Everywhere else (Codex, scripts, a terminal) dibs gives up after 8 minutes with exit 75, which fits a 10-minute tool call. `--wait` lifts the limit, `--max-wait 20m` sets your own.

To cap how long the command itself may run, use `dibs run <res> --time-limit 1h -m "..." -- <command>`: the clock starts when the command does (exit 124 when it runs out). Never put `timeout` around dibs: its clock counts the wait in line too, and a job that waits its whole limit is killed before it starts. dibs warns when it sees one. A wait ended by a signal (a `timeout`, a tool's limit, Ctrl-C) says so: the command never ran, how long it waited, what was ahead, and the line to rerun; its place is kept 2 minutes.

## Resources

| name | slots | memory | cores | free disk | pausable |
|---|---|---|---|---|---|
| sim | 1 | 3G | 1 | 8G | no |
| sim-own | 4 on 16 GB (RAM / 4G, at most 4), and only as many as free memory fits | 3G | 2 | 6G | no |
| xcode-build | 2 | 4G | 4 | 4G | no |
| playwright | 2 | 3G | 2 | 3G | yes |
| test | 3 | 2G | 3 | | yes |
| deploy | 1 per project (its repo's origin, or the folder outside git), up to 3 projects at once (`exclusiveBy: "repo"`, `across: 3`) | 0.5G | 1 | | no |
| heavy | 1 | 4G | 4 | 3G | yes |
| any other name | 1 | 1G | 1 | | no |
| `files:<path or glob>` | one holder per path | 0 | 0 | | no |
| `quota:<name>` | a token bucket from config | 0 | 0 | | no |
| `env:<name>`, `account:<name>` | 1 per project, any number of projects | 0 | 0 | | no |

A name close to a real one (`simulator`, `tests`, `xcode`) is refused with exit 2 and the right name, since two agents slipping differently would both get the real thing at once. A name of your own that looks like none of them starts a queue of its own.

Running jobs share a budget of 70% of the machine's memory (11 GB on 16 GB) and all its cores while the machine is busy, so light jobs run side by side and heavy ones take turns. The cores count what running jobs are measured using, not what they asked for, and so does memory: a run measured a few minutes counts at what it uses plus a margin (a fifth, between 0.25 and 1 GB), not its ask. dibs measures what each job really uses, failed and killed runs included, and once a command has run in a repo, its next runs there are planned at what they peaked at plus that margin, more or less than `--mem` says. `--mem` is the first guess for a command dibs has never seen, so asking honestly never costs you a turn (a command it hasn't measured yet goes by the same program on the same resource, so a new Playwright spec starts at what the others used, though that only raises an ask). `--cpu` says what you need up front.

Memory pressure at warning level holds new jobs while others run, with two ways past: a job of 3 GB or less that has waited 10 minutes, or that a person waits on (high, urgent, or `--by` with its reason), starts when the machine really has it free plus 1 GB, one at a time. Critical pressure holds everything but urgent work. Override any of it in `~/.dibs/config.json`; you only need the keys you change. State lives in `~/.dibs`. A resource you make up can have a name people read on the board: `"resources": { "gpu": { "slots": 1, "label": "The GPU" } }` (a quota takes `"label"` too).

## The rest of docs/

[docs/README.md](README.md) lists every page, by who it's for.

Platforms: Linux and Windows run the test suite in CI on every push, macOS before every release. What Windows doesn't have yet: [windows.md](windows.md).
