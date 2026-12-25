# Connecting Macs, phones and browsers

There are two different things people mean by "connect my Macs". Pick the one you want first, because they're set up differently and one doesn't give you the other.

| You want to | Use | What it changes |
|---|---|---|
| **See** every Mac's agents from one browser | [a dibs account](#see-all-your-macs-in-a-browser-a-dibs-account) | Nothing on the Macs. Browsers you sign in with can look at each one |
| **See** one Mac from your phone | [pair the phone](#see-a-mac-from-your-phone) | That phone can look, and more if you say so |
| **Share work**, so agents on one Mac can run jobs on the other | [a machine group](#run-jobs-on-another-mac-a-machine-group) | Every machine in the group can run commands on the others |

An account never lets one Mac run anything on another. A machine group never puts a Mac in your account. You can have both.

`dibs connect` lists these on any Mac and asks which you want. `dibs connect --list` shows what's connected to that Mac now, and what each thing may do.

## See all your Macs in a browser: a dibs account

Do this on **each** Mac you want to see. A Mac you haven't done it on isn't on the account, even if you're signed in on it.

1. On the Mac, turn the relay on once: `dibs service install relay`.
2. Sign in at [app.dibs.cc/account](https://app.dibs.cc/account), in the browser you'll use. The page says which address you're signed in as.
3. On the Mac, run `dibs connect --account` and open its link in that same browser. For a second Mac, get its link into that browser too (AirDrop, or copy and paste between Macs).
4. The page asks whether to add this Mac. Say yes only if you just ran the command yourself on your own Mac.
5. Check it: the Mac is in the page's list, and `dibs connect --accounts` on the Mac names the account.

The link works once, for 10 minutes. If you open it before signing in, the page keeps it while you sign in.

**What opening the link changes.** The Mac adds the account as one more thing that may look at it, and gets a copy of the account's key, so it can let your other browsers in. From then on, any browser that's signed in and holds the account's key sees that Mac's board, its messages between you and your agents, their questions, its history and the files agents sent. It sees secrets' names, never their values. It can't change anything, message agents or run commands, unless you ran `dibs connect --account --allow-actions`. Your other Macs and paired phones aren't touched.

To undo it: `dibs connect --accounts` on that Mac shows the account's id, and `dibs connect --remove <id>` takes the Mac off.

## See a Mac from your phone

`dibs connect --phone` on the Mac shows a QR code. Scan it with the phone, or type the code at app.dibs.cc. What the phone may do depends on how you made the code:

| You ran | The phone can |
|---|---|
| `dibs connect --phone` | look, and nothing else |
| `... --allow-actions` | also change things, **with no Face ID**: the list below |
| `... --allow-talk` | **everything `--allow-actions` allows, still with no Face ID**, and message your agents, answer their questions, hold all new jobs, add standing rules and sign other devices out, with Face ID each time |
| `... --allow-talk --no-actions` | look, and do the Face ID things |

What "act" lets a phone or browser change:

- **Jobs:** pause, resume, stop and reorder any job, limit an agent, cancel a scheduled run, drop a handoff or a work item.
- **Settings:** the machine's speed, your hours, how many notifications you get.
- **What you've allowed:** remove a standing rule, revoke a decision, or revoke a secret's permission. It can take these away, never add one.
- **Small things:** dismiss an alert, mark a thread read, show a file in Finder on the Mac.

It can't run a command of its own, message an agent, answer a question, read a secret, pair anything, or change the guard.

Your agents act on a message from you, so a phone that can talk is a remote control for that Mac. `dibs connect --list` says which of the three each phone has. To stop a phone from acting and keep the rest, run `dibs connect --no-actions <id>`: no pairing again. To give it nothing, `dibs connect --remove <id>`.

The dibs iPhone app can hold several Macs: pair it once with each, then switch between them from its Mac menu (Pair another Mac). That lets you see them all on the phone. It doesn't connect the Macs to each other.

## Run jobs on another Mac: a machine group

Every machine in a group can run commands on every other one, so only add machines you own. The machines talk to each other directly. The relay and your dibs account aren't involved.

They have to be able to reach each other first. Out of the box dibs listens only over [Tailscale](https://tailscale.com), so both Macs need to be on your Tailscale network. **Being on the same Wi-Fi isn't enough.**

1. On the Mac that will run the group: `dibs service install serve worker`, then `dibs connect --machine`. It prints an 8-character code and says how that Mac can be reached.
2. On the other Mac: `dibs join <code>`, then `dibs service install worker`.
3. Check it: `dibs machines` on either one lists both.

Limits on what each machine takes and sends, keeping a project's code on one Mac, and using a plain network address instead of Tailscale: [machines.md](machines.md).

## When it doesn't work

| What you see | What it means | What to do |
|---|---|---|
| "No Macs on this account yet" | You're signed in, and no Mac has been added to **this** account | Check the address the page shows, then run `dibs connect --account` on each Mac |
| You don't know which address your other Mac is on | | On that Mac: `dibs connect --accounts`. "Isn't on a dibs account" means it was never added to one |
| "That link was already used or has expired" | Links work once, for 10 minutes | Run `dibs connect --account` again |
| "One of your Macs can give it" | This browser is new to the account and needs its key | Press Ask my Mac, then run the command it shows on a Mac that's on the account |
| "Finish setting up here" | The account was started in another browser and never got a Mac or a passkey | Set it up here. Nothing is lost |
| "Couldn't reach the Mac" | Its relay isn't connected | On the Mac: `dibs service status`, then `dibs service install relay` |
| `dibs join` finds no coordinator | The two Macs can't reach each other, or the code ran out | Put both on Tailscale, and check `dibs pair --list` on the first Mac for an open code |

How the encryption works, and what the relay can and can't see: [relay.md](relay.md).
