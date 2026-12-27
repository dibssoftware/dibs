# The guard

Agents forget. You can tell every agent to wrap builds in `dibs run`, and an hour later one of them types a bare `xcodebuild`. The guard is a pre-tool hook that catches those commands before they run, in Claude Code, Codex, Gemini CLI, Cursor and OpenCode.

## What it does

Before each shell command an agent runs it reads the command, without running it, and looks for anything heavy outside `dibs run`: `xcodebuild` builds and tests, `xcrun simctl` (except `list` and other reads: `ui` without a value, `status_bar list`, `getenv`, `listapps`, `appinfo`, `get_app_container` and the like, and managing devices that aren't running: `create`, `delete`, `erase` and `runtime`), `swift test`, Playwright, vitest, jest, `npm test` and friends, `node --test`, `wrangler deploy`, `vercel deploy`, `ship*.sh`/`deploy*.sh` and `npm run deploy`. Then:

- **It blocks the command** and hands the agent the exact `dibs run` line to send instead, with a placeholder where its own words go: `cd ios && xcodebuild build` gets back `cd ios && dibs run xcode-build -m '<what this does and why, in plain words>' -- xcodebuild build`. The agent sends it again with `-m` saying what the build is for. The retry goes through your normal permission checks. The hook never approves anything on your behalf. It also tells the agent to put its plain words in the tool call's description, which is the line Claude Code shows you above the command ([guide.md](guide.md)).

Before 0.0.191, in a `bypassPermissions` session, the hook rewrote the command and let it through, labelled `guard: xcodebuild build`. It doesn't any more: every `dibs run` now says in plain words what it does, so you can read what each job is for, and only the agent knows that. A label made from the command would be the command again. `guard.rewrite` in config.json is no longer read.

It leaves alone `dibs` calls themselves, and commands after a `dibs hold` on the same line that the hold covers, but a heavy command elsewhere on a line with a `dibs` call still needs its turn (`xcodebuild build && dibs say done` is caught). It also leaves alone reads like `xcodebuild -list` or `-showBuildSettings`, words inside quotes, heredocs, `$(...)` and `bash -c` strings, and anything it can't parse. Any error inside the hook lets the command through unchanged and leaves one line in `~/.dibs/guard.log`. `DIBS_GUARD=off cmd` (or `env DIBS_GUARD=off cmd`) skips it for that command only, and `export DIBS_GUARD=off;` for the rest of the line; the words inside a quoted message don't count. It takes no lock and answers in about 50 ms, most of it Node starting.

```bash
dibs guard check "cd app && npm test"   # what it would do with a command, without a session
```

## Ending processes

`pkill`, `killall` and `kill $(pgrep ...)` end whatever matches, and on a machine full of agents that's often somebody else's work. On 2026-12-26 an agent ran `pkill -f "cat$" -u $USER -n` to stop its own stuck command. On macOS every word after the pattern is another pattern, so it ended every process with the person's name in its command line: five agents and a three-hour test run.

So the hook looks at what a command like that would really end, and turns it away when the session didn't start all of it. The refusal says how many processes, whose they are, and which are the session's own:

```
dibs guard: this pkill would end 294 processes, and your session started only 2 of them. The others: 14 agents ("api", "web", "docs" and 11 more); ... Nothing was ended.
On macOS every word after the pattern is another pattern, so "-u", "sam", "-n" each matched on their own. Options go before the pattern.
Yours: node (4123), sh (4188). End the one you meant by its number: kill <number>.
```

- **It asks, and never ends anything.** `pgrep` takes the same words as `pkill` and only lists. For `ps ax | grep server | awk '{print $1}' | xargs kill` it reads the process list and applies the same `grep` and `awk` to it. Ports work the same way (`lsof -ti:3000 | xargs kill`, `npx kill-port 3000`).
- **A command that only ends the session's own goes through:** anything under its own process, its jobs in dibs, and servers it left running whose environment still names it (macOS shows that for Node and Python, not for `sh`).
- **`kill 4123` always goes through.** So does `kill $!`, `kill $(cat server.pid)` and `pkill -P $$`.
- **What it can't follow is turned away** when the list comes from the running processes: a `$NAME` set nowhere, `ps ... | sed ... | xargs kill`. Looking first costs an agent one call.
- **A job from another computer** is checked on the computer it runs on, before it gets in line (exit 78, nothing ran).

It takes 50 to 200 ms, only for commands that look processes up, and nothing on any other. If `pgrep` or `ps` can't run, the command goes through, like after any other error in the hook. If the computer is so busy that looking takes over a second, the command is turned away and can be tried again. `DIBS_GUARD=off` doesn't skip it, since `kill <number>` always works; `"guard": { "kills": false }` in `~/.dibs/config.json` turns it off. Not on Windows. A `pkill` inside a script file or a program isn't seen.

## Leased files

The hook also runs before Edit, Write, MultiEdit and NotebookEdit, and before Bash commands that obviously write a file. A write to a path another agent holds a `files:` lease on is denied, with who holds it, why and until when. See [files.md](files.md).

## New sessions, messages and notices

On SessionStart, and the first SubagentStart of each subagent, the hook hands the agent a few lines on how to use dibs: wrap heavy work in `dibs run`, don't rerun a call that moved to the background, keep waiting on memory and disk, what each exit code says, quote file globs, that an agent may do anything the person can (and is logged doing it), and that a stopped job was stopped on purpose. Most agents never read the docs; this way they start with the rules.

Messages from the person (`dibs tell`) and dibs's own notices about an agent's jobs (stuck, over its memory, paused) reach the agent beside its next tool call. See [questions.md](questions.md).

## Reviews before merging

A repo can ask for another agent's approving review before anything merges into main. Commit a `.dibs.json` at its root:

```json
{ "reviewBeforeMerge": true }
```

`true` means merges into `main` or `master`; a list (`["main", "release"]`) names the branches. Then the hook reads each `git merge` (following `cd` and `git -C`) and `gh pr merge` an agent runs there. A `git merge` into one of those branches of a commit nobody approved with `dibs review approve` is denied, with the exact `dibs review request` line to ask for one, or the review already waiting and who has it, or the changes a reviewer asked for. An approval covers the commit it was given for: a commit after it needs another. `gh pr merge <n>` passes once a review asked with `--pr <n>` is approved, and `--match-head-commit <sha>` once that commit is; GitHub alone knows a pull request's base, so every `gh pr merge` in such a repo counts as one into main. A merge that names what it merges with `$VAR` or `$(...)` is denied too, since the hook can't tell what it is. `--abort` and `--continue` pass.

A `git push` that updates one of those branches is checked the same way: `HEAD:main`, `feature:main`, `+...:refs/heads/main`, a plain `git push` or `git push origin main` while main is checked out, and `--all` or `--mirror`. Each commit it would put there needs an approval, unless the remote already has it (by the local `origin/main`) or it's a merge commit whose merged-in side was approved, which is what `git merge` of an approved branch makes. Commits made on main itself are asked about as a range: the refusal names `dibs review request origin/main..main`. `--dry-run` and `--delete` pass; rebases, pulls and cherry-picks aren't checked.

`DIBS_GUARD=off` in front of the command (or `env DIBS_GUARD=off`, or `export DIBS_GUARD=off;` earlier on the line) skips this check as it skips the rest of the guard.

It costs nothing on other commands: the hook loads the check only for a command that mentions `git ... merge`, `git ... push` or `gh pr merge`, reads `.dibs.json` files from the repo up, and asks git one `rev-parse` only where one asks for reviews. Anything it can't make out lets the merge through. `"guard": { "reviews": false }` in `~/.dibs/config.json` switches it off on this machine. It's a hook on agents' tool calls, so the person merging in a terminal is never stopped.

## Commands that can't be undone (opt-in)

An agent decides for itself whether something is a one-way door, and one that wrongly calls a deploy reversible never asks you. `dibs doors on` has the guard recognize those commands itself. It's off by default, since Claude Code and Codex have permission systems of their own, and while it's off the hook doesn't load any of it.

With it on, an agent's command of one of these kinds is denied until you say yes:

| kind | what the hook recognizes |
|---|---|
| `force-push` | `git push --force`, `-f`, `--force-with-lease`, `--mirror` or a `+ref` over main, master or a branch the repo's `reviewBeforeMerge` names |
| `remote-delete` | `git push --delete`, `git push origin :branch`, `gh repo delete` |
| `deploy` | `wrangler deploy` and `pages deploy` (not `--env staging`, not a preview `--branch`), `vercel --prod` and `promote`, `fly deploy`, `firebase deploy`, `netlify deploy --prod`, `dibs run deploy` of a command told `production` |
| `testflight` | `altool --upload-app`, `asc builds upload`, `asc publish testflight`, `xcodebuild -exportArchive` with an upload destination, `fastlane pilot`, `eas submit` |
| `appstore` | `asc publish appstore --submit`, `asc review submit`, `asc versions release`, `fastlane deliver` |
| `publish` | `npm`, `pnpm`, `yarn`, `bun`, `cargo`, `poetry` and `uv publish`, `twine upload`, `gem push`, `gh release create` (not `--draft`) |
| `delete` | `rm -r` of `/`, a top-level folder, your home folder or a folder directly in it (not `/tmp`) |
| `database` | `DROP DATABASE`, `SCHEMA` or `TABLE` and `TRUNCATE` through `psql -c` or `mysql -e` to a server that isn't local, `wrangler d1 execute --remote`, deleting a D1 database, R2 bucket or KV namespace, `neon ... delete`, `reset` and `restore`, `supabase projects delete`, `db reset --linked`, `storage rm`, `turso db destroy` |
| `purchase` | `vercel domains buy`, `gcloud domains registrations register`, `aws route53domains register-domain`, a `stripe ... --live` create, confirm, capture or pay |

Only the command itself counts: words inside quotes (a commit message, an `echo`) and heredocs are data, and `--dry-run` passes. The denial gives the agent the question to ask, `dibs question "..." --about <kind> --wait`. With doors on, a question about one of these kinds goes to you whatever the agent says about it, and only your answer counts: an agent's `dibs answer` exits 78, and no standing rule or past decision answers it. Your yes lets one such command through, in that project, within the hour. `DIBS_GUARD=off` doesn't skip it.

Routine doors you've already approved shouldn't nag: `dibs doors allow testflight` is a standing yes, everywhere unless `--repo <dir>`, for commands with given words with `--match`, until a time with `--for 30d`. `dibs doors block <kind>` takes a kind's yeses back, `dibs doors off <kind>` stops checking a kind, and `dibs doors` lists it all. Only you may loosen (turn it off, stop checking a kind, say yes); agents may turn it on, check a kind again and take yeses back. Every change is logged with who made it, and every command that went through under a yes is on the trail and in `dibs history` with the yes it used. It's a hook on agents' tool calls (it checks only calls that carry an agent tool's environment), so your own terminal is never stopped.

## The subagent limit

Fan-outs that start together hit the account's usage limit together and die mid-edit. So the hook also counts subagents running at once across every Claude Code session on the machine, through the Agent tool (Task in older Claude Code) and the SubagentStart and SubagentStop events. It's off unless you set a limit. Past `agents.slots`, a spawn is denied with who is running how many. A denied spawn started nothing and isn't a failure: wait for one of your own subagents to report back, then spawn again. A session with none running can always start one, so a big fan-out elsewhere can't starve it. The board shows `subagents: 5 of 8 running (web-app x3, api x2)`.

Turn it on in `~/.dibs/config.json` with `"agents": { "slots": 8 }`. `"agents": false`, the default, means no limit.

It keeps its own small file and lock (`~/.dibs/agents.json`), never the queue's, and gives up and allows the spawn after a second if the lock is busy. A subagent whose transcript hasn't changed in a long while, or whose session exited, stops counting.

## Installing it

Pick one of these. Installing both runs the hook twice.

**Claude Code plugin.** In a session:

```
/plugin marketplace add dibssoftware/dibs
/plugin install dibs@dibs
```

or from a shell:

```bash
claude plugin marketplace add dibssoftware/dibs
claude plugin install dibs@dibs
```

The plugin brings the hook and a short `dibs` skill that tells agents how to queue, what exit 75 means, and how to trade places. It also puts its `bin/` folder on the Bash tool's PATH, so `dibs.mjs` works in sessions even before you install the CLI. `claude plugin disable dibs@dibs` turns it off. `dibs guard status` only looks at settings.json, so it reports a plugin install as "not installed".

**settings.json.** `dibs guard install` adds the hook to `~/.claude/settings.json` (PreToolUse for Bash and the edit tools, PreToolUse for Agent and Task, SubagentStart, SubagentStop, Stop and SessionStart), keeping everything else and the old file in `settings.json.dibs-backup`. Run it again after an upgrade: an older install that hooked fewer events is replaced, not added to, and `dibs guard status` says when yours is older. Install and remove are the person's: run them from Terminal. From inside Claude Code, your own `!` commands included, they're refused and nothing changes.

```bash
dibs guard install
dibs guard status                       # which tools it covers; exit 1 if none
dibs guard remove
```

**Faster: the resident guard.** The hook runs on every tool call, and starting Node for each one is most of its time on a busy Mac. `dibs service install guard` keeps one process answering it over `~/.dibs/guard.sock` (macOS and Linux, settings.json installs; the plugin's hook starts Node as before). Each call still runs on its own, with the session's environment, so it answers exactly as before. When the service isn't running, or doesn't answer within 2 seconds, the hook starts Node itself: a stopped service slows the hook down but never breaks a tool call.

```bash
dibs service install guard
```

**Codex.** Either the plugin, which Codex reads from the same marketplace and plugin files:

```bash
codex plugin marketplace add dibssoftware/dibs
codex plugin add dibs@dibs
```

or the hook alone, in `~/.codex/hooks.json` (`$CODEX_HOME/hooks.json` when that's set):

```bash
dibs guard install --for codex
```

Pick one: both runs the hook twice. Codex sends the same hook input as Claude Code (`tool_name` is `Bash`, and `permission_mode` is set), so the guard blocks heavy commands there too, as above. Its file edits arrive as one `apply_patch` call: every file the patch adds, changes, deletes or moves to is checked against file leases. Codex doesn't trust a hook until you review it: open `/hooks` in a Codex session and trust the dibs hook, and again after each update that changes it. The skill loads without that step. If Codex runs in a sandbox that can't write `~/.dibs`, `dibs run` fails there; give the sandbox that folder or run dibs outside it.

## Other agent tools

The same rules run in Gemini CLI, Cursor and OpenCode, through each tool's own hooks. As everywhere, the guard turns a heavy command away with the exact `dibs run` line, and the agent's retry, with its own `-m`, goes through that tool's own approval.

```bash
dibs guard install --for gemini      # ~/.gemini/settings.json
dibs guard install --for cursor      # ~/.cursor/hooks.json
dibs guard install --for opencode    # ~/.config/opencode/plugins/dibs.js
dibs guard install --for codex,gemini,cursor,opencode
dibs guard status                    # every tool, on or off
dibs guard remove --for cursor
```

Each install keeps everything else in the file and the old file beside it as `.dibs-backup`, and running it again after an upgrade replaces the old entries instead of adding a second set. Every tool runs the same hook command.

How sure this is, per tool. Codex, Gemini CLI and OpenCode were run for real (no paid model: `test/live/vendors/run.mjs` points each at a scripted model in Node), with the hook installed by `dibs guard install --for` into a throwaway home. Their real hook input is in `test/fixtures/vendors`, and the tests feed it to the hook. Cursor's CLI talks only to Cursor's servers, so it couldn't be driven that way: everything about it below was verified from its shipped code, not run, and `dibs guard status` says so.

| | version checked | heavy commands | leased files | new sessions | messages from the person |
|---|---|---|---|---|---|
| Codex | 0.167.1, run | `PreToolUse` on `Bash` | `apply_patch` | `SessionStart` | beside its next tool call |
| Gemini CLI | 0.70.0, run | `BeforeTool` on `run_shell_command` | `write_file`, `replace` | `SessionStart` | after its next shell command or edit (`AfterTool`) |
| OpenCode | 1.19.6 and 2.3.0, run | `bash` (1), `shell` (2) | `edit`, `write`, `multiedit`; `apply_patch` too, though no run offered it | the system prompt | added to its next such call's result |
| Cursor | cursor-agent 2026.11.22, verified from shipped code, not run | `preToolUse` on `Shell` | `Write`, `Delete` | `sessionStart` | after its next shell command or edit (`postToolUse`) |

- **Codex** gets a heavy command turned away like any other tool. Messages ride along as context alone: Codex treats an "allow" with no rewritten command as a broken answer.
- **Gemini CLI** turns a command away with `{"decision": "deny"}`, and the agent reads the `dibs run` line as the tool's error. Hooks get Gemini CLI's own environment, so `DIBS_HOME` and `DIBS_AGENT` reach them (only names like `TOKEN` and `KEY` are held back, and only when you turn on its redaction).
- **OpenCode** has no hook file, so dibs writes a plugin: a short JavaScript file that hands each shell, edit, write and patch call to the same hook and throws the `dibs run` line to block it, which is how OpenCode turns a tool call away. One file serves both plugin APIs (OpenCode 1's `server()`, OpenCode 2's `setup()`). A message is added to a finished call's result; a call that failed leaves it waiting for the next one. The plugin runs the hook with the Node found on PATH when you installed it, so run `dibs guard install --for opencode` again if that Node moves. dibs never overwrites or removes a `dibs.js` it didn't write.
- **Cursor** turns a command away with `"permission": "deny"`; cursor-agent shows the model `user_message`, so the `dibs run` line goes there. When the hook has nothing to say it answers `{}`, never `"allow"`: cursor-agent passes a hook's permission on to Cursor's servers, and what they do with it can't be read. cursor-agent also runs the hooks in `~/.claude/settings.json`, so `dibs guard install` alone already covers it; `--for cursor` adds the messages after each call, and cursor-agent drops the Claude Code copy because the command is the same, so the hook runs once.
- **Subagent limit.** Only Claude Code's subagents are counted. Codex's and Cursor's have hooks too, but no adapter yet.
- **Messages from the person.** An agent outside Claude Code gets messages under the name its dibs commands go by (`dibs threads` shows it). The hook finds them by that name and by the agent's process, so a message reaches it on its next tool call rather than its next dibs command.

**Factory, Copilot CLI, Amp and the rest.** No adapter yet. `dibs init` writes the instructions file each tool reads when its folder exists (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.config/opencode/AGENTS.md`, and the repo's own `CLAUDE.md` and `AGENTS.md`, which Cursor and most others read), so agents there know to use `dibs run`, but nothing catches one that forgets. Cursor keeps its user rules in its settings rather than a file, so outside a repo with an `AGENTS.md` it hears about dibs only from the hook. `dibs run` itself works under any agent or a plain terminal.

## Your own rules

Add rules or switch built-ins off in `~/.dibs/config.json`. A rule matches the command's first words (the first by basename, `*` as a wildcard) once `env`, `time`, `npx`, `xcrun` and the like are peeled off.:

```json
"guard": {
  "rules": {
    "pytest": { "match": ["pytest", "python -m pytest"], "res": "test", "unless": ["--collect-only"] },
    "vercel": false
  }
}
```

The built-in rule names are `xcodebuild`, `simctl`, `swift-test`, `playwright`, `vitest`, `jest`, `npm-test`, `node-test`, `wrangler`, `vercel` and `deploy-script`.

`"guard": false` switches off the blocking of heavy commands, but edits to files another agent leased are still turned away. `"guard": { "files": false }` stops only those, and `"guard": { "commands": false, "files": false }` turns both off.
