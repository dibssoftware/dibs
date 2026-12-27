# Working on dibs

dibs queues shared machine resources between AI agents: simulators, Xcode builds, browser suites, test runs, deploys, a person's attention later. It also sends jobs between machines. README.md says what it does for its users. This file says how to change it without breaking the agents that depend on it.

## A checkout can be production

If the `dibs` on your PATH is a link into a git checkout (`~/bin/dibs` -> `~/dibs/bin/dibs.mjs`, say), that checkout is production. Every agent on the machine runs whatever is on disk there on its next call, and the services (`dev.dibs.serve`, `dev.dibs.worker`, `dev.dibs.throttle` under launchd) run it too. A syntax error there breaks every session at once.

- Work in a worktree on a branch (`git -C ~/dibs worktree add ~/dibs-<topic> -b <topic>`), never in the checkout agents run.
- `main` only moves at a release (below).
- Never touch the live state in `~/.dibs`, the services, or `~/.claude/settings.json` from tests or experiments. Use a temp `DIBS_HOME`.

## Rules that don't bend

- **No dependencies.** Node built-ins only, on Node 22.24.0, 24.24.0, 26.15.1 or newer (src/nodecheck.mjs: older builds have known holes: CVE-2026-111497, the 2026-12-09 releases, CVE-2026-143945). No build step. `package.json` is only for distribution (`npm i -g @dibssoftware/dibs`): no dependencies, no scripts, ever. If you want a library, write the 30 lines you actually need.
- **The lease ends when the command ends.** Exit, crash or kill -9: the lease is released and the process tree is killed (or resumed and killed, if paused). Any new state must be reaped the same way, on the next state read, by whoever reads it.
- **State stays compatible.** Agents on the old version and the new one share `~/.dibs/state.json` during a rollout. New fields are optional; never rename or repurpose one.
- **Exit codes are an API.** The command's own code, or 75 timed out waiting (did not run), 74 not enough disk, 76 lost the coordinator or remote machine before the job started (safe to send again), 77 lost it after the job started on another machine (it may have run; check before rerunning), 78 refused, nothing ran (dibs secret run, dibs spend check, a one-way environment the person said no to), 70 dibs itself crashed (a bug in dibs, never the command's failure), 127 command didn't start, 2 bad usage, 1 nothing matched. Agents branch on these. A new one goes in DIBS_CODES (src/commands.mjs), `dibs help all`, the table in docs/reference.md and SKILL.md's reference table. The session primer names only 75 and 74, the two agents hit.
- **Never signal what dibs didn't start.** Check `pstart` before killing, stopping or resuming a pid or group. Pids and pgids get reused.
- **Never delete what dibs didn't create.** Simulators: only `dibs-pool-*`. Folders: only `~/.dibs/work` copies. Nothing under Claude Code's temp folders (`/private/tmp/claude-*`). One exception, the person's (2026-10-20): under twice the disk floor, src/diskwarn.mjs clears caches that rebuild themselves (npm's and Homebrew's caches, simulators simctl calls unavailable, DerivedData folders no build has touched in a day). Nothing else, and never in a test's DIBS_HOME unless DIBS_CLEAN says what. And folders an agent session marked with `dibs disk add` (src/diskuse.mjs, 2026-11-26), once every session that marked it has ended, only if it's still the same folder and still passes `refusal()`: never in Claude Code's temp folders, `~/.dibs`, a home folder's own, `~/Library` but DerivedData, or a repository's checkout.
- **Code leaves a machine only when the rules allow it.** `.dibs.json` stayOn and machine limits are checked on the sender before anything is uploaded, again at placement, and again on the worker, which re-reads the `.dibs.json` files from the copy it unpacked. Secret-looking files (`SECRET` in src/remote.mjs) never ship. Tokens are stored hashed and never logged. The admin token works from loopback only.
- **The guard hook never breaks a session.** Any internal error means allow, unchanged, exit 0. On Bash and edit calls it stays under 50 ms, so it takes no lock and loads only src/guard.mjs, src/files.mjs and src/util.mjs. A Bash command that may merge or push (git merge, git push, gh pr merge) also loads src/reviewgate.mjs, which reads .dibs.json files and, only in a repo that asks for reviews, runs one `git rev-parse` (about 30 ms), and for a push of a commit nobody approved two more git reads before it says no. A Bash command that mentions kill, pkill or killall also loads src/kills.mjs, which runs `pgrep`, `ps` or `lsof` (50 to 200 ms) only when the command would look processes up by name or port, never signals one, and never runs a word of the command that could do more than read. Subagent spawns, starts and stops load src/agents.mjs and take its own lock (agents.lock, never state.json's), giving up and allowing after 1 s. A Bash command its `TRAIL_HINT` matches (a commit, push, merge, tag, release, upload, publish) also loads src/trailnote.mjs, which appends one line to trail.jsonl: no lock, and never the command's text. Stored secrets: the hook checks a Bash command's or an edit's text only when `prints.json` exists (no secret stored, no cost) and then loads src/prints.mjs, which reads that one file and never a value. Messages from the person: the hook reads only `inbox.json` (absent when nothing is queued) and loads src/talk.mjs only when this agent has one waiting (dibs's own notices about its jobs arrive the same way), and with it src/signed.mjs, which reads relay.json only when a waiting message carries a phone's signature. SessionStart and a subagent's first SubagentStart load src/primer.mjs for three lines (two for a subagent), which read config.json and nothing else: every session pays for them, used or not. A Bash command that calls dibs, or that the guard turns away as heavy, reads firstuse.json; only the first one of each session and agent loads src/primer.mjs, which reads config.json and decisions.json for the rest of the rules and appends the key to firstuse.json (no lock). Every Bash and edit call reads `writers.json` (which agent wrote into which folder lately) and rewrites it only when this agent's note there is new or a minute old: no lock, best effort, and a Bash command that writes or deletes where another agent wrote lately gets a line of context, never a refusal. With `dibs service install guard`, bin/dibs-guard.mjs hands each call to src/guardd.mjs over its socket and runs the Node hook itself when the service is missing, slow (2 s) or answers anything but ok: a service that's down may slow the hook, never block or fail a call.
- **Agents may do anything the person can, and it's on the record.** No command is the person's alone (since 0.0.110), with one exception: approving a use of a stored secret, loosening a secret's rules and replacing a stored value (src/vault.mjs, exit 78), since an agent that could hand itself a credential makes the rules pointless; agents may still store a new secret, tighten and revoke. A command that changes the person's settings, the group of machines or another agent's work logs it with `logChange()` (src/owner.mjs), or, for a job, puts `by` on the job and the override event (src/override.mjs), so the board and `dibs history` name the agent that did it. A message or answer from an agent never reads as the person's. The machine's limits (memory, swap, disk, never pausing every job) are not permissions: they hold for everyone.
- **Plain `dibs` never hangs.** Other machines get 1.5 s; after that the local board prints with one line saying they couldn't be reached.

## Code style

Read the file you're changing and match it.

- Short functions, flat control flow, plain names. A helper used once usually shouldn't exist.
- Comments say why, in plain English. Delete any comment that restates the line below it.
- Messages say what happened and what to do next: `port 7420 is taken. Is a coordinator already running? (dibs machines)`.
- `catch {}` is for things that may fail without anyone needing to know (a stale pidfile, a best-effort cleanup). Anything the user needs to know about surfaces.
- Numbers with a reason get a named constant and a comment saying why that value.
- No emojis, no em dashes, no curly quotes, in code, output or docs.

## Tests

```bash
cd ~/dibs-<topic> && ~/bin/dibs run test -m "what you're testing" -- node --test --test-timeout=120000 test/*.test.mjs
```

Always run the suite through dibs: it spawns real processes and coordinators, and several agents share the machine. It takes about 70 seconds. Run it twice before calling anything done; timing bugs show up on the second run.

- Shared helpers (spawning the CLI, waiting for a condition, a temp `DIBS_HOME`, a simulated group of machines) live in `test/helpers.mjs`. Use them instead of copying new ones.
- Every test gets its own temp `DIBS_HOME` and cleans up every process it starts, including when setup fails halfway.
- Coordinators in tests bind to `127.0.0.1` only (`--bind 127.0.0.1`), never the Tailscale address.
- Test behavior, not implementation: run the real CLI where you can, and ask whether the test would fail if the feature were deleted.
- Wait for conditions (`until`), not fixed sleeps. If a sleep is unavoidable, comment why.
- Name tests after the behavior a user sees: `a sender that dies: its job is stopped`.
- Never run real `simctl`, touch real settings files, or depend on Tailscale being up. Seams for that:

| variable | what it does |
|---|---|
| `DIBS_HOME` | state folder (default `~/.dibs`) |
| `DIBS_FAKE_MACHINE` | JSON overriding memory, disk, load and swap readings |
| `DIBS_FAKE_DISK` | a file holding free disk in bytes, read at every reading, so a test can free disk under a waiting run (with `DIBS_FAKE_MACHINE` set) |
| `DIBS_FAKE_SIMCTL` | JSON file that plays CoreSimulator for the simulator pool |
| `DIBS_FAKE_FOOTPRINT` | JSON file of `{ pid: bytes }` read in place of real memory footprints; pids not in it read 0 |
| `DIBS_FAKE_MEMORY` | JSON file of `{ pid: bytes }` read in place of top's MEM plus CMPRS for every process, for the memory alert's list of what to close (src/alerts.mjs) |
| `DIBS_FAKE_UNSTOPPED` | set: the first look after a pause's first stop (src/platform.mjs unstoppedIn) reports every process in the job as not stopped yet, as on a loaded Mac where a starved low job hasn't taken the stop, so a test sees dibs raise it out of background priority and stop it again |
| `DIBS_FAKE_WAKETIME` | when the machine last woke (ms since 1970), read in place of macOS's kern.waketime, for the grace every waiter gets after a sleep (src/state.mjs) |
| `DIBS_YIELD_AFTER` | ms a waiter waits before it may make a `--pausable` job of its own priority yield (default 20 min, src/preempt.mjs), so a test sees a long wait in seconds |
| `DIBS_YIELD_GRACE` | ms a `--pausable` job asked to checkpoint gets before it's ended (default 2 min), so a test sees one that ignores SIGUSR1 ended |
| `DIBS_SAMPLE_MS` | how often leases are measured (default 10s), so a test sees a measurement quickly |
| `DIBS_SCRATCH` | where `dibs setup scratch --check` looks for the scratch volume |
| `DIBS_FAKE_ENOSPC` | a file: while it exists, state writes fail as ENOSPC would. It lists the steps that fail (`lock`, `state`, `notes`), or none for all |
| `DIBS_THIN` | `0` makes this caller's run and hold wait in Node instead of as a thin shell |
| `DIBS_BROKER_IDLE` | how long the broker stays up with nobody waiting (default 60s), so a test can see it exit |
| `DIBS_BROKER_START_WAIT` | ms a thin waiter gives the broker it started to come up before taking it for slow and waiting in Node (default 10s), so a test can see a slow start |
| `DIBS_THIN_GIVE_UP` | seconds a thin waiter goes without a broker before waiting in Node instead (default 15) |
| `DIBS_LOST_EXIT_MS` | how long a `worker --ephemeral` (an on-demand VM's) goes without its coordinator before it leaves (default 60s) |
| `DIBS_SHIP_AFTER` | seconds a load-held wait lasts before it tries an on-demand machine (default 300), so a test can see it ship |
| `DIBS_BOAT` | the boat CLI the coordinator runs for on-demand VMs (default `boat` on PATH). Tests point it at test/fake-boat.mjs, whose VM runs on this machine |
| `DIBS_MAX_WAIT` | the default wait limit outside Claude Code (8m), so a test can outlast it in seconds |
| `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`, `CLAUDE_CODE_SIMPLE` | whether dibs thinks a Claude Code tool call is waiting (no limit). test/helpers.mjs clears them; set them per test |
| `DIBS_PAIR_PORT` | the UDP port a coordinator answers pairing lookups on and `dibs join <code>` broadcasts to (default the coordinator's port, 7420), so a test's coordinator on a free port can be found |
| `DIBS_TAILSCALE` | the Tailscale CLI `dibs join <code>` asks for peers; `none` for no Tailscale, so tests never reach a real tailnet |
| `DIBS_CARRY_GRACE` | ms a session's transcript must be still, once its process is gone, before dibs hands its unfinished work on (default 2 min, src/carry.mjs), so a test sees it at once |
| `DIBS_LISTEN_POLL` | ms between `dibs listen`'s looks at its queue and its session (default 5000), so a test sees a listener notice its session is gone in a second |
| `DIBS_SERVE_TIMING` | shorter coordinator timeouts (beatHold, workerLost, clientLost) |
| `DIBS_CLAUDE_SETTINGS` | settings.json path for `dibs guard install` |
| `DIBS_CODEX_HOOKS`, `DIBS_GEMINI_SETTINGS`, `DIBS_CURSOR_HOOKS`, `DIBS_OPENCODE_PLUGINS` | the files `dibs guard install --for codex`, `gemini` and `cursor` write, and the folder the OpenCode plugin goes in (src/vendors.mjs). test/helpers.mjs points them into the test's DIBS_HOME and clears `XDG_CONFIG_HOME` and `CODEX_HOME` |
| `DIBS_CLEAN`, `DIBS_DERIVED` | the caches src/diskwarn.mjs clears, as `{label: argv}`, and the DerivedData folder; without DIBS_CLEAN a test's DIBS_HOME clears nothing |
| `DIBS_BACKUP_MS` | how often the coordinator checks for a dead throttle watcher and sends the low-disk notes itself (default 30s) |
| `DIBS_LAUNCHCTL`, `DIBS_LAUNCH_AGENTS` | the launchctl `dibs service` runs, and the folder its plists (or, on Linux, its systemd units) go in, so a test never touches the real services |
| `DIBS_DISK_GB` | bytes that stand for a gigabyte in src/diskuse.mjs's thresholds (the smallest share, fast growth, the list's cutoff), so a test's small folders count |
| `DIBS_SESSIONS` | the folder of Claude Code's session records (default `~/.claude/sessions`), so a test can make sessions that run and end |
| `DIBS_DISK_PLACES`, `DIBS_DISK_ROOTS`, `DIBS_DISK_CAP` | the places the disk report measures (`[{path, name, what, safe, why, cmd}]`), the folders whose repositories' worktrees it lists (a JSON list, default the home folder), and ms the whole report may take (default 60000), so no test measures the real home (src/diskreport.mjs) |
| `DIBS_HOG_MIN` | bytes a temp session folder must hold before a low disk notice names it (default 2 GB), so a test's small folders count |
| `DIBS_REVEAL` | the command the page's Reveal in Finder runs with the file's path (default `open -R`), so a test sees it without opening Finder |
| `DIBS_CLAUDE_TMP` | stands for `/tmp` when the guard looks for Claude Code's temp folder (`claude-<uid>` under it), so tests never touch the real one |
| `DIBS_SECURITY`, `DIBS_FAKE_KEYCHAIN` | the `security` CLI dibs secret stores values with (default /usr/bin/security); tests point it at test/fake-security.mjs, whose Keychain is that JSON file, so no test touches the real Keychain |
| `DIBS_SECRET_STORE`, `DIBS_SECRET_KEY` | where secret values live: `keychain` (macOS default) or `file` (AES-256-GCM in vault.enc), and the file store's key path |
| `DIBS_NO_SESSION`, `DIBS_AGENT`, `DIBS_AS` | who dibs thinks is calling |
| `DIBS_REPO` | the project a job belongs to, for resources one at a time per project (deploys); a worker sets it to the sender's origin for a job from another machine, whose copy has no .git |
| `DIBS_KEEP_MD` | `0` stops every dibs command from rewriting dibs.md when it's missing or behind the code (src/notes.mjs keep()). test/helpers.mjs sets it, so tests don't race over the checkout's own copy; a test of the rewrite sets `1` on a copied install |
| `DIBS_VERSION_FILE` | the version.mjs a running `dibs listen` watches for an update (src/news.mjs), so a test can bump one |
| `DIBS_UPDATE_URL` | where `dibs listen` asks for the newest release (default https://dibs.cc/mac/latest.json), so a test can count the asks; set, it also checks from a git checkout |
| `DIBS_FAKE_CODES` | pairing codes `dibs pair --remote` hands out first, comma-separated (src/relay.mjs freshCode), so a test can make two Macs pick the same drop name at the relay |
| `DIBS_VIA` | the paired browser a page action came through the relay from (src/web.mjs sets it); the person's actions are then recorded as "the person via <device>". Ignored for an agent |
| `CLAUDE_CODE_SESSION_ID` | the Claude Code session, which matches the guard's notes on which subagent took a file lease. test/helpers.mjs clears it |
| `AI_AGENT`, `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CODEX_SANDBOX`, `CODEX_THREAD_ID`, `CURSOR_AGENT`, `GEMINI_CLI`, `OPENCODE` | any of them makes a call an agent's (AGENT_ENV in src/owner.mjs). test/helpers.mjs clears them; set one per test |

Every bug fix comes with a test that failed before the fix.

`test/live/vendors/run.mjs codex|gemini|opencode [default|bypass|deny|always]` drives the real Codex, Gemini CLI or OpenCode against a scripted model (`test/live/vendors/fake-model.mjs`, no paid call) with the guard installed by `dibs guard install --for` into a throwaway home, and saves the hook's raw input and answers. Run it after changing `src/vendors.mjs` or the guard's answers, and copy any new input shape into `test/fixtures/vendors`. Cursor's CLI only talks to Cursor's servers, so its fixtures are built from its shipped code (`*.from-code.json`).

`bash test/live/approval/run.sh` shows what a person sees when Claude Code asks to approve a `dibs run`: the installed Claude Code in a throwaway home, this checkout's guard and a scripted model. Run it after changing the guard's wording or docs/guide.md. `test/account-page.test.mjs` (in the suite) runs app.dibs.cc/account's own scripts against the relay's account code and pretend Macs.

`test/live/two-machines.sh` runs multi-machine and on-demand VM behavior for real, between this machine and the boat VM its registry names (docs/machines.md). It bills a VM for a few minutes, so it's not in the suite: run it after changing `remote`, `serve`, `worker` or `ondemand`.

## Releasing

1. The suite passes twice in a row on the branch.
2. Bump `src/version.mjs`, the `version` in `.claude-plugin/plugin.json` (installed plugins only update when it changes), `DEFAULT_VERSION` in `install.sh`, `$DefaultVersion` in `install.ps1`, the `version` in `package.json`, the install link in docs/install.md and `MARKETING_VERSION` in `app/project.yml`, then run `xcodegen generate` in `app/`. test/version.test.mjs fails until they all agree with each other and with the top CHANGELOG section.
3. `claude plugin validate --strict .` passes. The repo root is the plugin root, so everything in it ships in the plugin's copy, and a `CLAUDE.md` at the root fails the check; contributor instructions live in `.claude/CLAUDE.md`.
4. Add a section to the top of `CHANGELOG.md`. Every session sees it once, so write it for agents: what to do differently, not how it works inside.
5. If the way agents should call dibs changed: the rules every agent reads first live in `rules()` in src/primer.mjs, and `node -e "import('./src/primer.mjs').then(m => m.writeRules())"` copies them into the top of `skills/dibs/SKILL.md` and docs/reference.md's "Tell your agents" (test/rules.test.mjs fails until they match). Keep them to what changes behaviour; everything else goes in the skill's reference, under "When you need it".
6. Merge into `main` in the checkout agents run. That's the rollout on your machines. Publishing it (dibs.cc, the GitHub tag, the Mac app) is in [docs/releasing.md](docs/releasing.md).
7. Restart the services so they load the new code: `launchctl kickstart -k gui/$(id -u)/dev.dibs.<serve|worker|throttle>`, then check `dibs service status` and `dibs machines`.

Commit messages say what changed for users. No AI attribution lines.

## Where things are

`bin/dibs.mjs` parses arguments and dispatches; `src/acquire.mjs` and `src/schedule.mjs` decide who goes next; `src/commands.mjs` runs and holds; `src/state.mjs` owns the state file and its lock; `src/platform.mjs` is everything that differs between macOS, Linux and Windows. The multi-machine pieces are `serve`, `worker`, `remote`, `trust` and `admin`. `preempt`, `simpool`, `guard`, `files`, `agents`, `quota`, `measure` and `board` are one feature each.

```
bin/dibs.mjs        command line: flags, help, the what's-new notice
src/acquire.mjs     getting in line, waiting, the wait message: one step that a waiter runs for itself or the broker runs for it
src/thin.sh         a waiting run or hold as a shell blocked on its FIFO; bin/dibs.mjs's first lines send run and hold here
src/broker.mjs      the one process that waits for every thin waiter: _enqueue, _broker, _rewait, _leave, the stuck-broker check
src/schedule.mjs    who goes next: rank, budgets, backfill, forecasts (pure functions)
src/commands.mjs    run, hold, release, when, why, mine, who, yield, ask, the board
src/board.mjs       the board's rows, as data other machines can read, and the other machines' sections
src/state.mjs       the shared state file and its lock, cleanup of dead holders, run history
src/proc.mjs        process liveness, which Claude session is calling
src/cool.mjs        dibs throttle, and its memory pressure check
src/hogs.mjs        under the disk floor: measuring Claude Code's temp session folders, telling the biggest's agent, naming it in disk waits
src/diskuse.mjs     dibs disk: each session's share of the disk and its agent told when over it or growing fast; folders a session marked deleted once it ends
src/diskreport.mjs  dibs disk's report of the biggest users on the machine, dibs's or not: what, whose, safe or not, the command; never deletes
src/diskwarn.mjs    under twice the disk floor: clearing caches that rebuild themselves, and telling every active session
src/preempt.mjs     pausing low and idle runs for urgent work and under memory pressure
src/reset.mjs       onRelease: queuing a resource's reset when a lease ends, and the supervisor that runs it
src/guard.mjs       dibs guard: the Claude Code hook, its rules, settings.json install
src/vendors.mjs     the guard in Codex, Gemini CLI, Cursor and OpenCode: each tool's hook input and answer, its install, the OpenCode plugin
src/files.mjs       file leases: paths and globs, which overlap, which shell commands write, the hook's refusal
src/agents.mjs      the subagent limit: the hook's Agent, SubagentStart and SubagentStop half, its own ledger and lock
bin/dibs-guard.mjs  the hook's entry point: sh hands the call to the resident guard when it runs, else Node loads only the guard and file leases (plus agents.mjs for subagent events)
src/guardd.mjs      dibs guard serve: the resident guard on ~/.dibs/guard.sock, one fresh worker (src/guardw.mjs) per call
src/quota.mjs       quota:<name> token buckets for shared rate limits
src/spend.mjs       dibs spend: the money ledger, caps per day or month, check (a one-way door past a cap, exit 78 on no), its own file and lock
src/questions.mjs   dibs question, questions, answer, hours: agents queuing questions for the person, its own file and lock
src/decisions.mjs   dibs decide, decisions: what's been decided, kept per project for good, and dibs question's look before asking (its own file and lock)
src/vault.mjs       dibs secret: credentials agents use unseen; values in the Keychain (or an encrypted file), names, rules and uses in vault.json
src/prints.mjs      fingerprints of stored values, for the guard, event redaction and remote jobs to spot one without loading it
src/talk.mjs        dibs say, tell, threads: one thread per agent, and handing the person's messages over in the hook (its own file and lock)
src/signed.mjs      the person's phone signature on what they send: checked again as the hook hands a message over, so words written into ~/.dibs never read as theirs
src/route.mjs       dibs who knows, tell --who-knows: which agent to ask, ranked from its edits, leases, runs, tasks and session
src/trailnote.mjs   the hook's half of the trail: noting a commit, push, merge, tag, release or upload before it runs
src/trail.mjs       dibs trail: checking those in reflogs and transcripts afterwards, plus suites and deploys from run ends; the recap, page, threads and phone read it
src/carry.mjs       work outlives the session: a session found ended with work open becomes a handoff of what dibs knows, offered to a listener in the same repo, else shown to the person
src/notices.mjs     dibs's notices to an agent about its own jobs (stuck, over its memory, paused), and the duplicate-run check; detection lives in acquire, plain and measure
src/primer.mjs      the few lines every new session and subagent hears about dibs, from the hook's SessionStart
src/answers.mjs     dibs ask: the closest passages from the docs
src/reviews.mjs     dibs review: agents asking each other to review a change, picking the reviewer, its own file and lock
src/reviewgate.mjs  the hook's check that a merge into main has an approving review, where .dibs.json asks for one
src/kills.mjs       the hook's check that a pkill, killall or kill with a looked-up list ends only what the session started
src/declare.mjs     the plain words every run, hold and later must carry (-m): the check, the refusal, and words for jobs that came without
src/later.mjs       dibs later: runs scheduled for a time or after something ends, its own file and lock; the worker runs them
src/owner.mjs       actor and logChange: who is calling (an agent's session name, or the person), for the record
src/measure.mjs     measuring what running leases really use, and the learned sizes
src/events.mjs      the event log (events.jsonl): lease starts and ends, waits, pauses, load samples, overrides; event() appends one
src/history.mjs     dibs history: busy time, waits and who waited, by resource, agent and hour, from the event log
src/alerts.mjs      dibs alerts: what's wrong and its fix (long waits, memory, idle slots, failed and lost jobs, dibs itself, disk), alerts.json, shown on the board, the page and the app
src/scratch.mjs     dibs setup scratch: the capped scratch volume's admin commands and --check
src/simpool.mjs     sim-own: the pool of simulators, dibs sims
src/simctl.mjs      the simctl calls the pool makes (test/fake-simctl.mjs stands in under DIBS_FAKE_SIMCTL)
src/remote.mjs      several machines: sending jobs, the working copy, join, machines
src/serve.mjs       the coordinator: placement, job relay, lost machines
src/ondemand.mjs    on-demand VMs (boat): asleep until a job needs one, woken, set up, and stopped when idle
src/trust.mjs       machine tokens, the coordinator's registry, limits, .dibs.json rules
src/admin.mjs       invite, kick, limit
src/worker.mjs      running other machines' jobs here
src/service.mjs     launchd / systemd / Task Scheduler services
src/platform.mjs    everything that differs between macOS, Linux and Windows
src/config.mjs      defaults, ~/.dibs/config.json, the paces, machine load (macOS and Linux)
src/util.mjs        sizes, durations, deadlines, formatting
src/version.mjs     the version number
test/               node --test: scheduling rules, the real binary under contention, and a simulated group of machines
.claude-plugin/     the Claude Code (and Codex) plugin and marketplace manifests
hooks/hooks.json    the plugin's guard hook
skills/dibs/        the plugin's skill: how agents should use dibs
docs/               the deep parts of the user docs
install.sh          per-user install into ~/.dibs-cli; dibs.cc serves it, the release's sum written in
install.ps1         the same for native Windows: ~\.dibs-cli, and dibs.cmd and a Git Bash dibs in ~\.local\bin
package.json        only so npm i -g @dibssoftware/dibs works: no dependencies, no scripts
release.sh          publishing a release on dibs.cc: the tarball, its sum, install.sh and the Mac app
```

No dependencies. Node 22.24.0, 24.24.0, 26.15.1 or newer (src/nodecheck.mjs). macOS and Linux use `ps` and process groups. Windows uses PowerShell's process table and `taskkill /T`. The suite runs on macOS, Linux and Windows in CI. On Windows it skips what can't exist there with `posixOnly(why)` and what isn't built yet with `windowsGap(why)` (test/helpers.mjs); in tests, `shPid` gives a shell's pid as Windows knows it, `realPath` and `sysPath` paths as dibs writes them.
