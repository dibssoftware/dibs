# Approving what your agents run

Your agent tool may ask you before an agent runs a command. With dibs, the command often looks like this:

```
cd ios && dibs run xcode-build -m "check the new settings screen compiles" -- xcodebuild -scheme App build
```

Read it in three parts:

- **`-m "..."`** is the agent's own words for what this is and why.
- **After the `--`** is the command that will really run. Judge that part.
- **`dibs run xcode-build`** only makes it wait its turn, so it doesn't collide with another agent's build. It adds nothing else.

You may see the agent try the plain command first and get turned down. That's the dibs guard sending it back to wait its turn. The guard never approves anything for you, so you're still asked about the new one.

If you can't tell what a command is for, say no and ask the agent. It costs nothing: a command that wasn't approved never ran.

## Pick "Yes", not "don't ask again"

Claude Code also offers "Yes, and don't ask again for: `dibs run *`". That rule is about the words `dibs run`, not about the command after the `--`, so it goes on to allow other commands an agent wraps in dibs.

What we checked, on Claude Code 2.1.358 on a Mac, in its normal ask-first mode, on December 25, 2026 (`test/live/approval/run.sh`):

- Picking it saved `Bash(dibs run *)` in that project's `.claude/settings.local.json`.
- The next `dibs run`, with a different command inside, ran without asking. With plain "Yes", it asked again.

We tried it with commands that make an empty file and a folder. We haven't checked which riskier commands Claude Code would still stop, or what other agent tools save.

To undo it, run `/permissions` in Claude Code in that project and remove `Bash(dibs run *)`.
