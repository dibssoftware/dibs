# Installing, upgrading and removing dibs

**Other agent tools.** `dibs on` sets up Claude Code. For the rest: `dibs guard install --for codex,gemini,cursor,opencode`, with the ones you use.

**Install.** `install.sh` downloads the release from dibs.cc and checks its sha256 before installing anything, puts dibs in `~/.dibs-cli` and links `~/.local/bin/dibs`. If anything fails, it says what and installs nothing. Each release is at `https://dibs.cc/releases/dibs-v<version>.tar.gz`, with its `.sha256` beside it. A pinned version from GitHub: `curl -fsSL https://raw.githubusercontent.com/dibssoftware/dibs/v0.0.202/install.sh | sh`. From a clone: `DIBS_SOURCE=<the clone> sh install.sh`.

**If npm says EACCES.** npm's global folder on that computer belongs to another user, often root. Use the install line above instead: it only writes to your home folder. Don't use `sudo npm`.

**Windows.** From PowerShell, no admin rights needed: `irm https://dibs.cc/install.ps1 | iex`. It checks the sha256 the same way, puts dibs in `~\.dibs-cli`, and makes `dibs.cmd` (PowerShell and cmd) and `dibs` (Git Bash, where Claude Code runs its commands on Windows) in `~\.local\bin`.

**Node.** 22.24.0, 24.24.0, 26.15.1 or newer. Older builds of those lines have known holes (the Brotli decoder CVE-2026-111497, the 2026-12-09 TLS and HTTP/2 fixes, and on 26 the JSON.parse hole CVE-2026-143945), and dibs's services refuse to install on them.

**Your agents' notes.** The install writes `~/.dibs-cli/dibs.md` (the agent instructions for this version) and a short marked note pointing at it to `~/.claude/CLAUDE.md`, to `~/.codex/AGENTS.md` if you use Codex, `~/.gemini/GEMINI.md` if you use Gemini CLI, `~/.config/opencode/AGENTS.md` if you use OpenCode, and to the `CLAUDE.md` and `AGENTS.md` of the git repo you ran it in, if those exist. The note sits between `<!-- dibs:start -->` and `<!-- dibs:end -->`, and an upgrade rewrites only those lines. Any dibs command puts `dibs.md` back when it's missing or older than the code it sits beside, so a git checkout updated by merges keeps it current too. `dibs init` does it by hand (`--repo` also makes this repo's `CLAUDE.md`), `dibs init --remove` takes it out, and `DIBS_NO_AGENT_NOTES=1` before the install line skips it.

**The Claude Code plugin.** Instead of `dibs guard install`, in a Claude Code session: `/plugin marketplace add dibssoftware/dibs`, then `/plugin install dibs@dibs`. Codex reads the same plugin ([docs/guard.md](guard.md)).

**Upgrade** by running the install line again (or `npm i -g @dibssoftware/dibs`), then `dibs guard install` again (with the same `--for`). Your queue and settings in `~/.dibs` stay.

**Uninstall:**

```bash
dibs off                                         # stops it, and takes its hook out of Claude Code
dibs guard remove --for codex,gemini,cursor,opencode   # the other agent tools you added it to
dibs init --remove                               # dibs.md, and the dibs note in CLAUDE.md and AGENTS.md
rm -rf ~/.dibs-cli ~/.local/bin/dibs ~/.dibs     # ~/.dibs is the queue, history and settings
```

**Words dibs uses.** A *resource* is something agents take turns on: `test`, `sim`, `xcode-build`, `playwright`, `deploy`, `heavy`, or a name you make up. A *turn* lasts exactly as long as the command. A *hold* (`dibs hold sim --for 20m`) keeps a turn across several commands. A *lease* on files (`dibs hold 'files:src/auth/**'`) keeps other agents' edits off them.

**Platforms.** The full suite runs on Linux on every push and on macOS before every release. Windows works, with gaps (no pausing or measuring yet): [the list](windows.md).
