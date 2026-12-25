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

Browsers on the account can only look, unless you ran `dibs connect --account --allow-actions`.

## See a Mac from your phone

`dibs connect --phone` on the Mac shows a QR code. Scan it with the phone, or type the code at app.dibs.cc. What the phone may do depends on how you made the code:

| You ran | The phone can |
|---|---|
| `dibs connect --phone` | look, and nothing else |
| `... --allow-actions` | also pause, resume, stop and reorder jobs, cancel scheduled runs, and change settings such as your hours. **It isn't asked to confirm** |
| `... --allow-talk` | **all of `--allow-actions`**, and message your agents, answer their questions, tell everyone to stop, and sign other devices out, with Face ID each time |

Your agents act on a message from you, so a phone that can talk is a remote control for that Mac. `dibs connect --list` says which of the three each phone has. To give it less, remove it with `dibs connect --remove <id>` and pair it again without the flag.

A phone is paired with one Mac at a time. Pairing it with a second Mac doesn't connect the two Macs.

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
