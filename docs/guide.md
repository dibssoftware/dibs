# Using dibs

dibs makes your coding agents take turns, and tells you when one of them needs you.

## Turn it on

```bash
dibs on
```

It starts by itself when you log in from then on. Your agents take turns without being told. `dibs off` stops all of it.

## See what's going on

```bash
dibs        # in your terminal
dibs open   # in your browser
```

Both say the same three things: what needs you, the last thing each of your agents told you, and what got finished. If something needs you, answer it right there.

## On your phone

Run `dibs connect`, pick **A phone**, and scan the code it shows. It asks what the phone may do:

| Pick | The phone can |
|---|---|
| Answer and message your agents | Answer questions and write to agents, with Face ID each time |
| That, and stop, pause or reorder jobs | Also change jobs and settings, **with no Face ID**. Anyone holding it unlocked can |
| Only look | See everything, change nothing |

What it sends is encrypted between your phone and your computer. The server in between can't read it.

Changed your mind? `dibs connect --list` shows what's connected. `dibs connect --remove <id>` disconnects it, and `dibs connect --no-actions <id>` stops it changing jobs. If you lose a phone, remove it.

## On more than one computer

Install dibs and run `dibs on` on each. Then run `dibs connect`, pick **Another computer**, and say what for:

**See both in one place.** Sign in at [app.dibs.cc/account](https://app.dibs.cc/account), then open the link `dibs connect` shows in that same browser. Do this on every computer you want to see. The first screen then has the agents from all of them in one list, and says which computer each is on. It only lets you look.

**Run each other's jobs.** dibs shows a code. On the other computer, run `dibs connect <code>`. Agents on either one can then use both. Only do this with computers you own, because each can run commands on the other. They have to reach each other over [Tailscale](https://tailscale.com); the same Wi-Fi isn't enough.

You can do both.

## When an agent asks to run something

Your agent tool may ask you to approve a line like this:

```
dibs run xcode-build -m "check the new settings screen compiles" -- xcodebuild build
```

- The words after `-m` say what it's for.
- What comes after `--` is what really runs. Judge that part.
- `dibs run` only makes it wait its turn.

Pick **Yes**, not "don't ask again for `dibs run`". That would let anything an agent puts after the `--` run without asking you. To undo it in Claude Code, run `/permissions` in that project and remove `Bash(dibs run *)`.

## When something's wrong

| You see | Do this |
|---|---|
| Your computer shows as offline | Wake it up. If it's awake, run `dibs on` there |
| "That link was already used or has expired" | Links and codes work once, for 10 minutes. Run `dibs connect` again |
| "No Macs on this account yet" | Check the page shows the email you meant, then run `dibs connect` on each computer |
| You don't know which email a computer is on | Run `dibs connect --accounts` on it |
| The other computer's code isn't found | Put both on Tailscale, and get a new code |
| Agents aren't taking turns | Run `dibs on` |

Anything else: `dibs doctor` checks dibs itself, and `dibs help <word>` finds a command.
