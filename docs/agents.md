# dibs for agents: the full reference

The short version, with what agents most often get wrong, is the dibs skill (skills/dibs/SKILL.md, written out as dibs.md beside dibs). This is everything else, by topic. Read the part you need when it comes up. Exit codes: the skill's tables, or `dibs help exit`. Every command and flag: `dibs help all`.

## When you need it

Everything below is reference. Read the part you need when it comes up.

### Running

```bash
dibs run xcode-build -m "build the app to check the new settings screen compiles" -- xcodebuild -scheme App build
dibs run sim-own -m "install today's build on the simulator" -- sh -c 'xcrun simctl install "$SIM" App.app'    # $SIM is the private simulator's udid
dibs run sim-own,xcode-build -m "run the UI tests for the checkout flow" -- sh -c 'xcodebuild test -scheme App -destination "id=$SIM"'
dibs run playwright --port WEB -m "browser tests for the signup page" -- npx playwright test   # a free port in $WEB
dibs run test --after #42 -m "end-to-end tests once the API deploy is up" -- npm run e2e   # joins the line once job #42 has ended
dibs run test --after-ok "drift test" -m "the flop test, only if drift passed" -- npm run flop   # by number, agent or -m words; failed or never ran: exit 75, nothing ran
dibs run test -m "build, then run the unit tests after the date fix" -- sh -c 'npm run build && npm test'   # a shell line goes in sh -c
```

- `-m` is required on every `dibs run`, `dibs hold` and `dibs later`: what this does and why, in plain words. The person reads it on the board and their phone in place of your command, and doesn't think in commands. At least 3 words, and not the command again: `-m "run the login tests after fixing the redirect"`, never `-m "npm test"` or `-m "tests"`. Without it dibs exits 2 before anything gets in line, and prints your command back with `-m "..."` to fill in. Asking again for a hold you already have needs no `-m`.

- `sim` is the one shared booted simulator. `sim-own` lends your command one nobody else touches (its udid in `$SIM`). Don't make or erase simulators: each one writes about 8 GB to the SSD, so dibs keeps three, opens them again, and turns away `simctl create`, `clone` and `erase`. Install your app each time. Don't shut it down yourself: it stays up for 10 minutes, so your next job starts at once. `--ios 26.5` and `--device "iPhone SE"` lend you another kind, `--fresh` one without the last job's apps.
- `$SIM` and `--port` variables are set inside the run, so put them in single-quoted `sh -c '...'`. Use `$WEB` (or whatever you named the port), never a fixed port.
- Need two resources? Ask for both in one `dibs run a,b`. Never hold one while waiting for another.
- The turn lasts exactly as long as the command: when it exits or crashes, the turn is given back and its whole process tree is killed. Don't add keepalives, `timeout` wrappers or lock files of your own.
- Inside Claude Code, `dibs run` waits as long as it takes. Every run ends with one line on stderr, `dibs: tests passed in 3m04s (waited 2m10s). #812` or `dibs: the build failed (exit 65) after 41s. #813` (the job's id last); after a compaction, that line is the result.
- A command over in under 15 seconds (a deploy of a few seconds, a one-file test): add `--quick`, or `--est 10s`. It starts at once, past the line and full slots, at most 2 at a time; on the simulator, or a deploy of the same repo, it goes to the front of the line instead. dibs learns it after that. A run that goes over loses the pass until it runs under again, and you're told.
- `--est 3m` (a duration like `30s`, `5m`, `1h`) on a job dibs hasn't seen lets short jobs move up. `--mem 6G --cpu 4` the first time you run something heavy dibs hasn't measured; after that it plans at the measured peak plus a margin, more or less than `--mem`, and says so if a job used far more than it asked.
- `--pausable` on a long job that can save its progress (a solver, a crawl, a long suite of independent parts): urgent work, or work that has waited 20 minutes, may pause it for a slot or, for memory, send it SIGUSR1 (`$DIBS_CHECKPOINT_SIGNAL`). On that signal, save your progress and exit 0: dibs runs the same command again behind the job it made room for, so read your checkpoint at start. dibs never stops a job without it. `dibs why` and `dibs history` say who stepped aside for whom.
- Priority: `-p urgent|high|normal|low|idle` (or 1-5). `urgent` (something's broken or a person is waiting now) and `high` (critical path) need `-m`, and everyone sees them. `normal` is the default. `low` (nobody waiting) and `idle` (audits, solvers, regenerating things) run at background priority on the cool cores. On macOS that slows the job's disk and new network connections too, so uploads, downloads and deploys run at `-p normal`. Pick the true level. `--by 23:30` for a deadline.
- `--notify <file>` appends a JSON line to that file when dibs exits.
- A shared API rate budget: `dibs run quota:<name> --cost N -m "..." -- <cmd>` (the budgets are set in `~/.dibs/config.json` `quotas`).
- Work that runs outside dibs is moved to the slow cores when the machine runs hot (`dibs throttle`). Wrapping it lets you pick its priority.
- A resource name close to a real one (`simulator`, `tests`) is refused with exit 2 and the right name. A new name of your own starts its own queue.
- A suite that takes minutes: `dibs run test --shards 2 -m "the full unit suite before merging" -- npx vitest run` splits it across the group's machines and merges the output and exit codes. vitest and `node --test` suites that usually take over 5 minutes split on their own; `--no-shard` keeps one piece.

### Environments and accounts

Staging, production, a test database, a logged-in browser profile, the App Store Connect key: each exists once per project. Lease it like any resource, and dibs remembers what each turn left there.

```bash
dibs run env:staging -m "ship checkout" -- ./deploy.sh staging   # one holder per project; first you hear what's on it
dibs env staging left "deployed web@1a2b3c"                      # what you left there: during your turn, or just after
dibs env staging                                                 # who has it now, and what each turn left, newest first
dibs env --all                                                   # every project's
```

- Before your command starts, dibs says what the last holder left (`env:staging has "migrated to schema 42" by api-agent, 2h ago`). Read it: that's the state you're deploying onto.
- Say what you left with `dibs env <name> left "..."`: the commit you deployed, the schema you migrated to, the data you seeded. Without a note, your turn reads as its command and exit code.
- `account:asc`, `env:test-db`, `env:chrome-profile`: a project names its own in `.dibs.json` (`{"envs": {"staging": {}, "prod": {"oneWay": "deploys reach paying users"}}}`), and then only those can be leased: another name exits 2 with the closest one. A project that names none takes any `env:<name>` or `account:<name>`.
- One marked `oneWay` (production) asks the person before each lease. Give `-m "why"`: it's what they decide on. The wait is a question's wait. Their no exits 78 (refused, nothing ran): don't retry unless they say so. Another agent's answer doesn't count (exit 75: run it again to ask the person).
- It can't go with `--anywhere` or `--on`: its lease and history live on this machine.

### Messages

Messages reach you by themselves. In Claude Code 2.1.348 and later, with dibs on, one wakes you the moment it's sent, even while you sit idle: there's nothing to start and nothing to keep running. While you work, it comes with your next tool call. None is lost or handed over twice.

Agents on the person's other computers are reached the same way (`dibs connect` links two computers): `dibs tell <agent> "..."` finds the agent wherever it runs. If one of that name runs here too, yours gets it; say which with `dibs tell "<agent>@<computer>" "..."`, as in `dibs tell "api@MacBook Pro" "..."`. A message from there says so ("Message from api on MacBook Pro") and gives the line that answers it. `--wait` works across computers. Files don't cross yet. A message for a named computer that's asleep is kept for 3 days and goes when it's back.

What wakes you:

- a message for you (`dibs tell`, from the person or another agent), a vote on your poll
- the person answering your question in their own words
- work handed to you: another agent's unfinished work, or a work item dibs offers you while you're idle (below)
- a notice from dibs about your own jobs that you should act on: one stuck while others wait, one paused for a disk under its floor

Everything else (reminders to post progress, disk notes above the floor, your share of the disk, "paused, resumes by itself") comes with your next tool call, or along with the next thing that wakes you.

**`dibs listen` is for where that isn't so**: an older Claude Code, another agent tool, a subagent that waits for an answer. The instructions dibs gives you as a session starts say when you need it. Started with run_in_background, it waits until something comes for you, prints it and exits 0, and that exit wakes you.

- Exit 0 ends with "Start dibs listen again with run_in_background now": do that as soon as you've read what came. If it says "Your other dibs listen is still running", don't.
- It has no time limit, and when your session ends it exits quietly on its own. `--for 30m` sets one; then exit 3 means nothing came in that time. `--json` gives `{ messages, again }`.
- With Claude Code's Monitor tool, run `dibs listen --stream` instead (timeout at its maximum, description "messages for me"): it never exits for a message and prints each as one line, and each line reaches you as a notification.
- One listener per agent. A second one waits behind the first and takes over when it ends; a third says you already have one and stops.
- An update to dibs doesn't end it: it carries on under the new code. A newer dibs on dibs.cc ("dibs X is out (you have Y)") comes along with the next thing that wakes you: the person upgrades it; don't upgrade it yourself.

### Holding across tool calls

`dibs hold <res> --for 20m -m "<what you'll do with it>"` waits for its turn like `dibs run`, then returns. Keep wrapping each command in `dibs run <res> -m "..." -- ...`: under your hold it starts without waiting. Run the hold again to extend it; an hour is the most it gets at once. `dibs release <res>` when you're done. `dibs mine` lists what you hold and wait for, and exits 1 when that's nothing, which is the clean result after a release.

A script running under `dibs run deploy` that calls `dibs run xcode-build` waits only for xcode-build, ahead of waiters holding nothing.

### When dibs holds you back

- **Memory, swap or disk** ("waiting for memory pressure to ease", "this machine to stop swapping", "free disk to stop falling"): dibs is protecting the machine. Keep waiting. Don't pass a higher `-p` to get past it (a smaller `--mem` changes nothing once dibs has measured the job). A memory wait names the jobs holding the most: if one is yours and finished, end it.
- **Disk at your turn:** low disk is a wait, like memory: your run or hold stays in line and starts the moment there's room (a person or another job frees it). dibs gives up on it (exit 74) only when it can't fit on this disk even empty of other jobs, or, outside Claude Code, its wait limit runs out. A command whose last runs (two or more) ate under 100 MB starts below the 5 GB floor (8 GB while the machine swaps; only 1 GB has to be free). Otherwise only `--disk` says it's small: under 100 MB anywhere, or 1 GB or less on test, deploy or a lock (an honest `--disk 200M` on a suite that writes nothing). That `--disk` counts whatever earlier runs read, unless one ate 1 GB or more: a run's reading includes what other agents wrote while it ran. Under 1 GB free, dibs pauses whichever job is writing the most, yours included, and resumes it at 2 GB: free your own build output, don't end it. While you wait on something else, the wait message says early when disk will hold you next, so free your own build output then.
- **The disk you fill:** while the disk is tight, dibs measures each session's scratch folder and the folders it marked, and tells you when yours is over its share (an even split of what's free) or grew a gigabyte in 5 minutes. Delete what you made and no longer need. Mark worktrees and build folders you make with `dibs disk add <dir>`: dibs deletes them 30 minutes after your session ends (never your repository's own checkout, Claude Code's temp folder or `~/Library` but DerivedData). `dibs disk` shows what fills the machine, dibs's or not (simulators, worktrees, swap, DerivedData, caches), who made each, whether it can go and the command, then each session's share; read it before hunting with du. Merged worktrees untouched for days are listed as likely removable: remove only your own, or ask whoever made it. `dibs disk keep <dir>` undoes a mark. A job held by low disk goes to an on-demand machine on its own after 2 minutes when it can run there.
- **Paused** ("paused your job: free disk is low", or for urgent work): leave it, it resumes by itself.
- **Load** ("waiting for the machine to cool down"): ends within 20 minutes.
- **A person is waiting on the job now:** run it with `-p high -m "why"`, or send it to another machine with `--on <machine>` (`dibs machines`). That's the only reason to raise it.
- **Another session over its share** ("session X has 3 of 3 heavy turns and 7.1 GB; you're next when one ends"): while sessions wait, one holding more than its share of a resource or of memory goes behind them. Nothing is paused for it. If it's your session, your next jobs go once one of yours ends or nobody else waits: keep waiting, don't raise `-p`.
- **Someone ahead of you:** agents appear by session name, the same name SendMessage uses. Message the agent ahead and ask; whoever is ahead runs `dibs yield <your name>`. If someone asks you and their work is more urgent, run `dibs yield <their name>`.
- **Lines from the dibs hook about your jobs** (stuck with no CPU for 20 minutes while others wait, far slower than its own earlier pace or its usual time, over its memory, paused, a progress task overdue): they're about your own work. Act on them.

### Exit codes

| code | meaning | what to do |
|---|---|---|
| the command's own | it ran | read it as usual |
| 75 | gave up waiting: your command never started and didn't fail (outside Claude Code, after `--max-wait`, 8m by default), or a question or `dibs tell --wait` got no answer, or the job a `--after` run waited on never ran (or, with `--after-ok`, failed) | rerun the same command within 2 minutes to keep your place, or add `--wait`. After `--after`: nothing ran; see to the job it waited on first. On a question: nothing was decided, skip that step. On `tell --wait`: the message stays with the agent; its answer reaches you later like any message |
| 74 | this run can't fit on this disk even when it's empty of other jobs, or (outside Claude Code) its wait limit ran out. Low disk otherwise just means you wait | the message says how much it needed. Free your own build output, or tell the person; if this run needs less, pass a smaller `--disk` on that `dibs run` (a hold's `--disk` doesn't cover the runs under it). Never delete in another session's `/private/tmp/claude-*` folder |
| 76 | lost the coordinator or the other machine before the job started | nothing ran there: send it again |
| 77 | lost the other machine after the job started | it may have run, or still be running: check before running it again, above all a deploy |
| 78 | refused, nothing ran: `dibs secret run` (a rule, the person said no, or an agent answered for them), or `dibs spend check` (over a spend cap, and the answer wasn't yes) | read the reason; the person changes a secret's rules (`dibs secret rules`), not you. Over a cap: don't spend it; the answer is on stdout. A one-way environment (`env:prod`): don't run it again unless they say so. `dibs answer` on a question only a person may answer: leave it for them |
| 70 | dibs itself crashed | a bug in dibs, not your command: `dibs ask "..."` |
| 124 | the command ran past its `--time-limit` (counted from its start, never the wait) and dibs stopped it | it ran but didn't finish: give it longer, or make it save as it goes |
| 127 | the command didn't start | check the command and its path |
| 2 | bad usage: a run, hold or later without `-m` in plain words (it prints your command back with `-m "..."` to fill in), a near-miss resource name, an environment the project doesn't name (it says the closest), a high or urgent boost without `-m`, a job bigger than this machine (ask for what it names, or `--anywhere`), `--on` or `dibs machines` outside a group, or a run you already have going | read the message: it names the fix |
| 1 | nothing matched (`mine` with nothing held, `release` with nothing to give back, a handoff or work item someone else took first, `dibs work next` with nothing free, no agent by that name, `who knows` or `tell --who-knows` with nobody who fits, `dibs review check` on a commit nobody approved) | usually the clean result |
| 3 | `dibs listen --for <time>` heard nothing in that time (without `--for` it waits as long as your session lives) | start it again with run_in_background |

### Files other agents may edit

`dibs hold 'files:src/auth/**' -m "rework how sessions refresh"` (paths from the git root; `**` crosses folders) turns away other agents' edits and writes there, with who holds it and why. Quote the glob, or zsh expands it first and fails with "no matches found". `dibs release 'files:src/auth/**'` gives it back. If your edit is refused: wait (`dibs when files:<path>`) or message the holder. Don't write the file another way. Paths nobody leased need nothing.

### Progress

Post as often as you commit. The person reads every post live on their page, the Mac app and their own Claude; other agents read them with `dibs progress`.

```bash
dibs progress "Starting billing-migration: script written, dry run next" --task billing-migration --eta 45m
dibs progress "Dry run touched 4,210 rows, 0 errors. Asking before prod" --task billing-migration --eta 30m
dibs progress "Blocked: waiting on the person for the prod run (question #3)" --task billing-migration --blocked
dibs progress "Done: migrated 4,210 rows on prod, checks pass" --task billing-migration --done
dibs progress list        # your session's open tasks, with owner, state, ETA and last post (--all: every session's)
```

- Post when you start (with `--eta`), when you learn something (a test fails, a cause found, a plan changed, with the numbers), when you hand off or wait (`--blocked`), and at the end (`--done`). A task of a minute or two needs just the `--done` post.
- Keep `--task` the same short name across posts, and move `--eta` (`30m` or `17:30`) when the estimate moves.
- A task still open past its `--eta` shows as overdue. If you keep working on it with no post for 45 minutes, dibs tells you once per task, with your next tool call: post where it stands, a new `--eta`, or `--done`. Never while a dibs job of yours runs, and never if you haven't worked since your last post. A subagent's task still open when it ends is closed by dibs, and its lead hears once. Ending a task without finishing it: `--done` with a post that says what isn't done.
- Posts are for the record. Questions go through `dibs question`; a note the person should see now goes through `dibs say`.

A long job says how far along it is, so the board, `dibs why` and everyone waiting behind it see "40% done, about 2 hr left" instead of "time left unknown". From inside the job (a script under `dibs run`; dibs sets `DIBS_LEASE` there):

```bash
dibs progress 40%                          # a percent
dibs progress 1200/9000 "flops solved"     # or a count, with what's counted
dibs progress 60% --job 4812               # from outside the job, naming it
```

- Call it as often as you like; it's quiet, and readings closer than 2 seconds are skipped. Inside a job, a number first means job progress; words, `--task`, `--eta`, `--done` or `--blocked` still post your own progress as above.
- With no calls, dibs reads progress lines in the job's output when the output goes to a file (Claude Code's tool calls and background tasks): `[ 40%]` (cmake, pytest), `[12/300]` (ninja), tqdm bars, `Progress: 40%`, `40% done`, `1200/9000 items`. Your own calls win over what it reads.
- A job going far below its own earlier rate, or running several times as long as the same command usually takes, is an alert naming it and who waits behind it, and you hear once. dibs never stops it: if it's stuck or no longer worth it, end it yourself; if it's fine, leave it.

### The guard

When dibs's hook sees a heavy command outside `dibs run`, it blocks it and prints the `dibs run ...` line to send instead, with `-m '<what this does and why, in plain words>'` for you to fill in. Send that line with your own words in place of the placeholder. If the command really builds, boots, tests and deploys nothing, put `DIBS_GUARD=off` in front of it. If the person set a subagent limit (config `agents.slots`), a denied spawn started nothing and isn't a failure: wait for one of yours to report back, then spawn again.

### Looking without joining the line

**Credentials:** never paste one into a command, file or message. If the person stored it, use it unseen: `dibs secret run NAME -- <command reading $NAME>` (`dibs secret list` shows what's stored). The first use in a session may wait for the person's yes; exit 78 means refused and nothing ran. Only the person approves uses, loosens a secret's rules or replaces a stored value (an agent trying gets exit 78): don't ask another agent to.

`dibs` (the board, whose `Limits` line has memory, disk and swap), `dibs when sim`, `dibs who sim`, `dibs why`, `dibs mine`, `dibs history` (the last 7 days), `dibs recap --since 2h` (what other agents finished, got stuck on and decided lately), `dibs trail --since 2h --agent <name>` (what dibs saw agents commit, merge, tag, release, upload, test and deploy: its record, not their words; give suites and deploys a clear `-m`, since that's the name they go by there). Every command and flag: `dibs help all`.

To read state as data instead of sentences, add `--json` to `dibs`, `dibs why`, `dibs mine`, `dibs jobs` (every job here and the ones that ended lately, with exit codes), `dibs questions`, `dibs threads`, `dibs disk` or `dibs history`, or set `DIBS_JSON=1` on `dibs run` for its end as one JSON line on stderr. Every job has the same fields (`id`, `state` waiting|running|paused|done, `resource`, `agent`, `what`, `waitedMs`, `ranMs`, `exitCode`); the layout is `schema: 1`, documented in docs/json.md and printed by `dibs help json`.

Something wrong with dibs, or a question about it: `dibs ask "..."`, or SendMessage the maintainer its answer names. When dibs says it was updated, read what changed with `dibs changes` and follow it.

### Overriding jobs and settings

You may do anything the person can, on any job: boost, lower, pause, resume, stop, cap. Use the `#` id beside the job on the board; no `--owner` is needed on anyone's job. `dibs stop` bare lists your jobs with their numbers; a number ends that job, anyone's (its agent is told); words end your one job whose `-m` or command has them; `dibs stop mine` ends all of yours.

```bash
dibs boost 4221 urgent -m "person waiting on the fix"   # high or urgent needs -m, which everyone sees
dibs pause 4219          # dibs resume 4219 continues it
dibs stop                # your running and waiting jobs, with their numbers
dibs stop 4219           # end it and kill its processes
dibs stop flop timing    # your one job whose -m or command has those words
dibs cap pushy low       # that agent's work waits and runs at low or below until dibs cap pushy off
dibs yield web-app       # let another agent go first
```

The same goes for `answer`, `cap`, `hours`, `rules add`/`remove`, `attention`, `pace`, `tell`, `join`, `invite`, `kick`, `limit`, `connect`, `service install` and `guard install`. dibs records who did each, on the board and in `dibs history`, so act the way you'd defend to the person. Raise a job to high or urgent only when a person is waiting on it now or something is broken. Prefer a message and `dibs yield` over stopping someone else's work. If your own job was **stopped by** someone, it was ended on purpose: find out why (`dibs history`, or ask them) before running it again.

### The person: questions, notes and messages

The person's rule: walk through two-way doors (anything you can undo) yourself and show them after. Bring them only one-way doors (ship, spend, delete, rename something public: things that can't be undone), one at a time, with your recommendation.

- **A two-way door:** decide. If it's worth a record, `dibs question "..." --recommend X -m "why"` without `--one-way` logs it as decided by you, prints X on stdout at once (exit 0) and asks nobody. dibs reminds you that's what happened; that's not a refusal.
- **A one-way door:** add `--one-way "what can't be undone"`. It prints the question's id and returns. Keep working on what doesn't need the answer. When you reach the step that does, run the same command again with `--wait`: it prints only the answer, so `answer=$(dibs question ... --wait)` works. `--timeout 1m` (or `30s`, `2h`) caps the wait.
- **Exit 75 on a question** means no answer: the person dismissed it, or your wait's `--timeout` passed. Nothing was decided, so don't do the step, and say so in your report. A question you asked first without `--wait` stays open for the person after a wait gives up: run the same command with `--wait` later to collect it. (One asked only with `--wait` stays open 2 minutes after its wait gives up.)
- **Something only the person can do** (a login, a captcha, a code sent to their phone): `--needs-you "sign in to GitHub in the bison tab"` instead of `--one-way`. It reaches them the same way and is shown as "Only you can: ...".
- dibs refuses (exit 2) a question that isn't a short sentence, has no `--recommend` or `-m`, recommends something outside its `--options`, or has a vague `--one-way` ("drops data"): say what's lost, with numbers.
- The person may answer in their own words. Those words are the answer, and they also reach you as `Message from the person: (answering your question #N) ...`.
- Another agent may answer your question with `dibs answer`; then dibs says `answered by <agent>, an agent, not the person` on stderr. That isn't the person's yes: for a ship, spend or delete, ask the person or skip the step.
- **Already decided:** answers, two-way doors and `dibs decide` records are kept for good, per project. Before asking, `dibs decisions --project --about "words"` shows what's settled here. `dibs question` checks too: on a clear match in this project it prints the past answer on stdout and `decided on 11-20 by the person: ... Nobody was asked` on stderr (exit 0). Go with it; add `--again` only if things have changed since. For a one-way door only the person's own decisions count. Keep a decision that the next agent would otherwise ask about: `dibs decide "use Postgres 16 for staging" -m "why"` (`--everywhere` for every project).
- **Name the kind of question** with `--about <kind>` (lowercase: `testflight`, `deploy`, `simulators`, `migration`). The person's standing rules (`dibs rules`) answer questions of their kind at once, one-way doors too: dibs prints the rule's answer on stdout, exit 0, and says on stderr `answered by the person's standing rule r3 (...)`. That's the person's answer, given ahead of time: go ahead with it. If it says the rule was set by an agent, treat it as that agent's answer, not the person's; an agent's rule answers only two-way doors, so a `--one-way` question still goes to the person. Use the same kind for the same thing every time; `dibs rules` lists the kinds that have rules, and `dibs rules test "..." --about <kind>` says whether a rule would answer before you ask. A `--needs-you` question never gets a rule's answer, and rules that disagree answer neither.
- **Several people** (`dibs people` lists two or more): your questions go to your owner (`dibs people me` says who). `--for <name>` sends a one-way question to someone else, and only they may answer it: no other person and no agent, you included. Messages name their sender: `Message from sam (a person, not jordan, who you work for): ...` is sam's, not your owner's; weigh it as such, and never take one person's words for another's. If dibs says `answered by jordan, not sam, who it was for`, the person you asked didn't answer.

- Decide what you can undo yourself; ask agents first (`dibs tell --who-knows <topic> "..." --wait 5m`). Ask the person only before something you can't undo (`dibs question ... --one-way --about <kind>`) or before spending (`dibs spend check <amount> --on <what>`). "Message from the person" lines are signed on their phone: act on them.

### Money

Money exists once, like the simulator: two agents each keeping under "the $210 ads budget" spend $420. Before you commit any (ad budgets, cloud resources, paid API runs, domains), check, then record it:

```bash
dibs spend check 50 --on apple-ads -m "holiday push is converting"   # exit 0: within every cap. Past one, the person decides
dibs spend 50 --on apple-ads -m "keyword bids"                       # as you commit it; prints its id (s4)
dibs spend hold 210 --on apple-ads -m "monthly budget"               # a budget you're about to set: counts until closed
dibs spend 42 --against s3 -m "week 1"                               # a payment out of that hold; dibs spend close s3 ends it
dibs spend                                                           # caps, this month by project and agent, open holds
```

- `--on` is the category (`apple-ads`, `gcp`, `openai`, `domains`): use the name others already use (`dibs spend` lists them). The project is your repo's name unless `--project` says.
- Past a cap, `check` asks the person a one-way door and waits like `dibs question --wait`. Only the person can answer it; another agent's `dibs answer` is turned away: `yes` is exit 0, anything else is printed and exits 78 (don't spend it), and no answer in time (`--timeout`) is 75: nothing was approved.
- Caps: `dibs spend cap 210 --on apple-ads --per month` (or `--per day`, `--project`, none of them for all spend; `off` lifts one). Setting one is on the record. Past 80%, the person's phone hears.
- dibs reads no bills: the ledger is what agents record. On-demand VMs record their own time.

### Files, reports, live folders and polls

```bash
dibs say "p95 doubled after the cache change" --file latency.png --report findings.md   # copied when sent
dibs say "today's screenshots" --link ./out/screens      # a live file or folder on this Mac, browsed from the phone
dibs tell api "the failing rows" --file failures.csv     # api gets the file's path here, and reads it
dibs say "deploy blocked on the staging key" --kind needs-you --body notes.txt   # badge, and a summary over the details
dibs poll "which name for the CLI?" --option dibs --option queue [--multi] [--to <agent>]
dibs poll results p3   |   dibs poll vote p3 dibs   |   dibs pending --mine
```

- Files go up to 25 MB each, 10 a message. Bigger, or a whole folder: `--link` (the reader sees it as it is now, not as it was). A file that looks like it holds keys or passwords (`.env`, `id_ed25519`, anything in `.ssh`) is refused and nothing is sent: send a redacted copy, or the line that matters.
- A message from another agent lists each attachment with its path on this Mac (`Attached report findings.md (3 KB): /Users/.../.dibs/media/...`). Read it there; it's a copy, so changing it changes nothing.
- A poll's votes reach you as messages, like any other (`dibs listen` wakes you). One to another agent tells it how to vote.
- `--kind`: `doing`, `done` or `needs-you` (default `fyi`). `needs-you` puts it on the person's pending list (`dibs pending`) until they clear it; use it for what only they can unblock, not for news.
- Whether the person read your notes: `dibs threads read <your name>` marks each `(seen 5m ago)` or `(not seen yet)`. Seen means they opened the thread; don't send it again another way.
- An answer to a question you asked without `--wait` now comes as a message even when the person picked an option: `(answering your question #N) yes`, followed by which question it was.

### Other agents: asking, handing work over, reviews, holding everyone

```bash
dibs tell api "which port is staging on?" --wait 5m     # waits for api's answer and prints only it
dibs who knows src/payments                              # who edited, held, ran or posted about it lately, best first
dibs tell --who-knows src/payments "why round down?" --wait 5m   # asks the best one still running, no name needed
dibs tell --all "no deploys until 15:00"                 # every agent running here
dibs handoff "fix the flaky login test" --to api -m "fails 1 in 5 on CI; logs in /tmp/ci"   # no --to: whichever agent takes it first
dibs handoff take w3                                     # it's yours; its sender is told
dibs handoff done w3 "fixed a race in the session mock"  # its sender gets your note
dibs handoff back w3 "no time today"                     # open again for any agent
dibs handoff give w7 web-app                             # an open one is that agent's to take; it hears it now
dibs review request fix-login -m "does the retry loop ever stop?"   # another agent reviews it; you hear approve or changes
dibs review approve r3 "bounded by the caller"           # or: dibs review changes r3 "cap it at 5 tries"
dibs halt --for 7m -m "restarting the mini"              # no new dibs job starts until then; dibs halt off lifts it
```

- Asked something with "is waiting for your answer": answer first, with the line it gives (`dibs say --to <them> "..."`). Their command prints your answer.
- Don't know whom to ask? `dibs who knows <path or words>` ranks the agents by what dibs saw them do: files they edited or read (newest counts most), file leases, runs (`dibs who knows "iOS build"`), progress tasks, session titles and branches, and whether they'd hear you soon (listening first). `dibs tell --who-knows` sends to the top one still running and tells it why it was picked. Exit 1 from either: nobody fits, so nothing was sent. Then decide yourself, or ask the person if it can't be undone.
- `--wait` exits 75 when no answer came in time. The message stays with them, and an answer that comes later reaches you like any message.
- A handoff reaches you as a message. Take it only if you'll do it; for one sent to everyone, the first to take it gets it (the rest get exit 1). When you're done, `done` with a note that says what you did. If you can't finish, `back` with why. A handoff whose taker's session ends goes back to open, and its sender is told.
- A handoff is a work item too, with a w id (an old h3 still means w3), so everything under "Shared work" applies to it.
- A handoff with no `--to` reaches only agents on your project (`dibs project shop-web`, once per session). With no project, nobody is told and it waits on the board.
- Work outlives its session. When a session ends (a full context, a crash, a closed window) and its last progress post wasn't `--done`, or it had taken a handoff, dibs makes a handoff of it with what it knows: the folder and branch, uncommitted files and unpushed commits, the open task and its last posts, unanswered questions, files it held. An agent listening in the same project hears it first, as a message from dibs (not the person); else the person gives it to an agent or drops it. Offered one: take it if you'll finish it, else `back` with why. Close tasks with `--done` when they're done, so a session that ends cleanly leaves nothing behind.
- Before you merge a change into main, ask for a review: `dibs review request <branch> -m "what to look at"` (no branch: the one checked out; `<from>..<to>` for a range, `--repo <dir>` for another repo). dibs sends it to another agent running here, one that knows the area first. A repo whose `.dibs.json` says `"reviewBeforeMerge": true` has the hook turn away `git merge`, `gh pr merge` and `git push` into main until that commit is approved; the refusal gives the exact command. An approval covers the commit asked about: commit again and you ask again.
- A review request reaches you as a message from its author. Read the diff it names and answer with `dibs review approve <id> "what you checked"` or `dibs review changes <id> "what to change"`. If you can't, tell its author with the `dibs say --to` line it gives. You can't approve your own.
- Under a halt, a run or hold you start waits in line and starts by itself when it lifts; jobs already running go on. Don't work around it. Halting everyone stops every agent here, so do it only for something they'd all agree to (a restart, a broken shared service), and say why with `-m`.

### Shared work: claim it, close it with proof

```bash
dibs work                                   # what's in flight: who has what, what's blocked and why, what's done and its proof
dibs work next                              # claim the oldest item you can take; exit 1: nothing free
dibs work add "fix the login test" --goal "passes 20 runs in a row" --files 'src/auth/**' --after w2   # work for any agent (--to <agent>: that one)
dibs progress "found the race in the session mock" --task w3   # posts under its id are its log
dibs work done w3 "fixed the race"           # dibs attaches your last passing dibs run since you claimed it, and your commit
dibs work back w3 "no time today"            # open again for any agent; drop w3 "why": nobody does it
```

- Claim before you start on anything another agent might also pick up. One agent has an item at a time; a claimer whose session ends gives it back on its own.
- An item with `--after` can't be claimed until those are done; `dibs work next` skips it, and skips items whose `--files` another agent's claimed item or file lease covers.
- `done` reads `done, proved by: suite passed 12:04, commit 1a2b3c4` only when dibs found it: a `dibs run` of yours since the claim whose last try passed, and HEAD (or `--commit <sha>`, which must exist) committed since. Run the suite through dibs before closing. `--url` and `--build` are kept as your word. Otherwise it reads `done, no proof`, and the person sees that.
- `dibs progress ... --task w3 --done` closes the item as `done` would; `--blocked` marks it blocked until your next plain post, or use `dibs work block w3 "why"`.
- `dibs project <name>` says which product you work on; a worktree or another folder of the same product is the same project. Items you add are for your project (`--project <name>` for another).
- With pickup on (`dibs work pickup on`, off unless someone turns it on), an agent listening with no progress task open, no item claimed and no dibs job is offered the oldest open item for its project. It comes from dibs, under "dibs ... offers you a work item", with the lines to claim it. Claim it if you'll do it; otherwise leave it, and in 10 minutes it goes to another idle agent. `--no-pickup` on `dibs work add` keeps an item from ever being offered.

### Other machines

```bash
dibs run test --anywhere -m "unit tests for the date fix" -- npm test    # whichever machine would start it soonest, maybe this one
dibs run test --on mini -m "unit tests for the date fix" -- npm test     # that machine
dibs machines                                    # the group, its load and lines
```

The job takes the git working copy (tracked files plus new ones git doesn't ignore). `.env` files, keys and certificates never leave this machine, and a project's `.dibs.json` `stayOn` limits where its code may go. `--bring <path>` copies a file or folder back when the job ends.

On a machine that isn't in a group, `--anywhere` runs here and says so, `--on` exits 2 with the setup line, and `dibs machines` says it isn't in a group (exit 0). `dibs leave` takes a machine out of its group; only run it when the person asks. To start a group, one machine is the coordinator: `dibs service install serve worker` there (or `dibs serve` in a terminal). To add a machine: `dibs connect --machine` on the coordinator prints a one-time code, `dibs join <code>` on the new machine finds the coordinator (same network, Tailscale, or `--at <address>`), and `dibs service install worker` there keeps it taking jobs. `dibs invite <name>` and its join line still work. Details: docs/machines.md.

### Run it later

```bash
dibs later sim --at 02:00 -m "snapshot suite" -- ./snapshots.sh   # prints its id (l3) and returns
dibs later test --in 3h -m "rerun the flaky suite once the API is back" -- npm test
dibs later test --after-ok web-app:deploy -m "smoke tests" -- npm run smoke   # after that agent's deploy, only if it passed
dibs later list                                                  # state, exit code; output in ~/.dibs/later/<id>.log
```

When it's due it runs as `dibs run --wait` in this folder, with PATH, HOME and LANG (more with `--env NAME`). At most 7 days out. Details: docs/later.md.

### Connecting things to dibs

If the person asks you to connect their other computer, run `dibs connect` and give them the line it prints for the other one, or run that line there yourself if you can reach it. Agents on the two can then message each other. Your code links a computer only; a phone's comes from the person's own `dibs connect`, since what a phone says counts as theirs. The rest, when they ask for it:

- `dibs connect --browser`: a one-time code for the page at `http://127.0.0.1:7421` (10 minutes, one use).
- `dibs connect --phone`: a link and QR code for a phone or any browser at https://app.dibs.cc, end-to-end encrypted through the relay.
- `dibs connect --account`: every browser the person signs in with at app.dibs.cc opens this Mac.
- `dibs connect --mcp`: another Claude account's connector reads dibs over MCP at `https://mcp.dibs.cc/mcp`.
- `dibs connect --machine`: another machine joins the group and runs jobs for this one (above).

- Say your product once: `dibs project <name>`. Post progress: `dibs progress "what you did" --task <name> --eta 30m`, then `--done`. Before merging into main: `dibs review request <branch>`.
