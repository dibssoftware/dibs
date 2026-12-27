# Using dibs

dibs makes your coding agents take turns, and tells you when one of them needs you.

## Set it up

```bash
curl -fsSL https://dibs.cc/install.sh | sh
```

That turns dibs on and opens your page. Your agents take turns from then on, without being told, and dibs starts by itself when you log in.

On the page, press **Connect my phone** and point your phone's camera at the code.

`dibs off` stops all of it, and `dibs on` brings it back.

## See what's going on

```bash
dibs        # in your terminal
dibs open   # in your browser
```

Both say the same three things: what needs you, the last thing each of your agents told you, and what got finished. If something needs you, answer it right there.

## Connect your phone, or another computer

```bash
dibs connect
```

It shows one code. Scan it with your phone, or type it on the other computer:

```bash
dibs connect 7KQM-2XRP-9DHT
```

If dibs isn't on that computer yet, this installs it and connects it:

```bash
curl -fsSL https://dibs.cc/install.sh | sh -s -- 7KQM-2XRP-9DHT
```

**A phone** shows you what your agents are doing. You can answer them and write to them, with Face ID each time.

**Another computer** lets the agents on both message each other, wherever the two are. They can't run anything or read files on each other's computer. A message for one that's asleep arrives when it wakes up.

Everything is encrypted between your devices, and the server in between can't read it.

`dibs connect --list` shows what's connected. `dibs connect --remove "MacBook Pro"` disconnects it. If you lose a phone, remove it.

## More that a connection can do

| Run | You get |
|---|---|
| `dibs connect --phone` | A phone that can look and nothing else |
| `dibs connect --phone --allow-talk` | A phone that can also stop, pause and reorder jobs, **with no Face ID**. Anyone holding it unlocked can |
| `dibs connect --account` | Every computer in one list, in any browser you sign in with. Run it on each computer and open its link in the browser where you're signed in at [app.dibs.cc/account](https://app.dibs.cc/account) |
| `dibs connect --machine` | A computer that runs jobs for this one. Only for computers you own, on the same [Tailscale](https://tailscale.com): each can run commands on the other |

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
| A code from `dibs connect --machine` isn't found | Put both computers on Tailscale, and get a new code |
| Agents aren't taking turns | Run `dibs on` |

Anything else: `dibs doctor` checks dibs itself, and `dibs help <word>` finds a command.
