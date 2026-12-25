# dibs

Air traffic control for your coding agents.

You run several AI coding agents at once (Claude Code, Codex, Cursor, Gemini CLI) on one computer. They don't know about each other. One reinstalls an app in the iPhone simulator while another is halfway through testing it, and four builds at once run the machine out of memory. dibs makes them take turns on the things only one of them can use at a time, lets them message each other and you, and only asks you the questions that can't be undone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dibs-page-dark.png">
  <img alt="The dibs page: every agent's running and waiting jobs, their progress posts, and what needs you" src="https://raw.githubusercontent.com/dibssoftware/dibs/main/docs/images/dibs-page.png">
</picture>

## Install

```bash
curl -fsSL https://dibs.cc/install.sh | sh    # or: npm i -g @dibssoftware/dibs
dibs guard install                            # Claude Code agents use dibs without being told
dibs guard install --for codex,gemini,cursor,opencode   # and the other agent tools you use
```

macOS and Linux, with Node 22.24.0 or newer. No sudo and no dependencies. The install also tells your agents dibs is there: it writes their instructions to `~/.dibs-cli/dibs.md` and adds a short note pointing at it to `~/.claude/CLAUDE.md`, Codex's `AGENTS.md`, Gemini CLI's `GEMINI.md` and OpenCode's `AGENTS.md`.

## What your agents do with it

An agent puts `dibs run` in front of anything that would collide. It waits for its turn and hands it on the moment the command ends, however it ends. Everything else still runs at once.

```bash
dibs run test -m "login tests after the redirect fix" -- npm test   # wait for a turn at the test runner, then run the tests
dibs run sim -m "check the new onboarding screens" -- ./ui-test.sh   # the iPhone simulator, one agent at a time
dibs                                           # the board: who has what, who's next, how much memory is left
dibs tell web-app "use the staging database"   # a message that reaches that agent on its next step
dibs question "Ship build 123?" --options yes,no --recommend yes --one-way "testers get it at once"
```

Every run says in plain words what it's for (`-m`), and that's what you see on the board, the page and your phone, not `npm test`. dibs turns away a run without it. The last line is the only kind of question that reaches you. Agents decide anything that can be undone themselves, and dibs keeps a record of who did what.

With `dibs guard install`, an agent that forgets gets turned away with the exact `dibs run` line to use instead. Nothing is approved on your behalf.

## What you get

- **One answer.** Plain `dibs` says what needs you and what your agents last told you. Your phone, the apps and the page say the same. `dibs board` says who has what and who's next.
- **A page for you.** What needs you, how your agents are doing and what got finished, at `http://127.0.0.1:7421` (`dibs web`). Every job is one level down, where you can move it up, pause it or stop it.
- **On your phone.** `dibs connect` opens the same page on a phone or any browser, end to end encrypted. A dibs account shows you every Mac you add to it.
- **Messages.** One thread per agent. You write to an agent and it reads it on its next step; agents write to each other the same way. `dibs listen` wakes an idle agent the moment a message arrives.
- **Questions only when it can't be undone.** An agent asks with its recommendation and keeps working. You answer from the page, the Mac app or the terminal.
- **Caps on what agents spend.** Agents record ad budgets, cloud bills and paid API runs as they commit them, and check first with `dibs spend check`. You set caps per day or month, per project or category; past one, the agent has to ask you. Your phone hears at 80%.
- **Alerts with the fix.** When something goes wrong (a long wait, a stuck job, memory holding work back, a full disk), dibs says what and the one thing to do about it.
- **Your own Claude can see it.** The page is also an MCP server, so you can ask Claude "what are my agents doing?".
- **More than one machine.** Join another computer with `dibs connect --machine`, and agents send work to whichever machine is free. This is separate from an account, which only lets you look ([which do I need?](docs/connect.md)).
- **A Mac app.** The board in your menu bar: [dibs.cc/mac](https://dibs.cc/mac).

## Learn more

- [dibs.cc](https://dibs.cc)
- [Connecting Macs, phones and browsers](docs/connect.md): seeing your Macs from a browser or phone, or having them share work
- [Approving what your agents run](docs/approvals.md)
- [All the docs](docs/README.md)

## Details

**Install.** `install.sh` downloads the release from dibs.cc and checks its sha256 before installing anything, puts dibs in `~/.dibs-cli` and links `~/.local/bin/dibs`. If anything fails, it says what and installs nothing. Each release is at `https://dibs.cc/releases/dibs-v<version>.tar.gz`, with its `.sha256` beside it. A pinned version from GitHub: `curl -fsSL https://raw.githubusercontent.com/dibssoftware/dibs/v0.0.196/install.sh | sh`. From a clone: `DIBS_SOURCE=<the clone> sh install.sh`.

**If npm says EACCES.** npm's global folder on that computer belongs to another user, often root. Use the install line above instead: it only writes to your home folder. Don't use `sudo npm`.

**Windows.** From PowerShell, no admin rights needed: `irm https://dibs.cc/install.ps1 | iex`. It checks the sha256 the same way, puts dibs in `~\.dibs-cli`, and makes `dibs.cmd` (PowerShell and cmd) and `dibs` (Git Bash, where Claude Code runs its commands on Windows) in `~\.local\bin`.

**Node.** 22.24.0, 24.24.0, 26.15.1 or newer. Older builds of those lines have known holes (the Brotli decoder CVE-2026-111497, the 2026-12-09 TLS and HTTP/2 fixes, and on 26 the JSON.parse hole CVE-2026-143945), and dibs's services refuse to install on them.

**Your agents' notes.** The install writes `~/.dibs-cli/dibs.md` (the agent instructions for this version) and a short marked note pointing at it to `~/.claude/CLAUDE.md`, to `~/.codex/AGENTS.md` if you use Codex, `~/.gemini/GEMINI.md` if you use Gemini CLI, `~/.config/opencode/AGENTS.md` if you use OpenCode, and to the `CLAUDE.md` and `AGENTS.md` of the git repo you ran it in, if those exist. The note sits between `<!-- dibs:start -->` and `<!-- dibs:end -->`, and an upgrade rewrites only those lines. Any dibs command puts `dibs.md` back when it's missing or older than the code it sits beside, so a git checkout updated by merges keeps it current too. `dibs init` does it by hand (`--repo` also makes this repo's `CLAUDE.md`), `dibs init --remove` takes it out, and `DIBS_NO_AGENT_NOTES=1` before the install line skips it.

**The Claude Code plugin.** Instead of `dibs guard install`, in a Claude Code session: `/plugin marketplace add dibssoftware/dibs`, then `/plugin install dibs@dibs`. Codex reads the same plugin ([docs/guard.md](docs/guard.md)).

**Upgrade** by running the install line again (or `npm i -g @dibssoftware/dibs`), then `dibs guard install` again (with the same `--for`). Your queue and settings in `~/.dibs` stay.

**Uninstall:**

```bash
dibs init --remove                               # dibs.md, and the dibs note in CLAUDE.md and AGENTS.md
dibs guard remove                                # and dibs guard remove --for codex,gemini,cursor,opencode
dibs service remove serve worker throttle web    # only the ones you installed
rm -rf ~/.dibs-cli ~/.local/bin/dibs ~/.dibs     # ~/.dibs is the queue, history and settings
```

**Words dibs uses.** A *resource* is something agents take turns on: `test`, `sim`, `xcode-build`, `playwright`, `deploy`, `heavy`, or a name you make up. A *turn* lasts exactly as long as the command. A *hold* (`dibs hold sim --for 20m`) keeps a turn across several commands. A *lease* on files (`dibs hold 'files:src/auth/**'`) keeps other agents' edits off them.

**Platforms.** macOS and Linux run the full suite in CI on every push. Windows works, with gaps (no pausing or measuring yet): [the list](docs/windows.md).

## License

dibs is free to use, change and share under the [GNU Affero General Public License v3](LICENSE) (AGPL-3.0-only), at home or at work. If you ship a changed dibs, or run one for other people over a network, the AGPL says you share your changes under the same license.

If your company can't use AGPL software, or you want to build dibs into something you don't open source, buy a commercial license from Creayo LLC: licensing@dibs.cc.

Contributions are welcome: [CONTRIBUTING.md](CONTRIBUTING.md). Before your first pull request is merged you sign a contributor license agreement, which lets Creayo LLC offer your change under both licenses.
