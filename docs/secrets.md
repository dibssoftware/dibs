# Secrets

Agents need credentials: an App Store Connect key, an API token, a database password. Pasted into a chat, a credential ends up in the agent's transcript, the shell's history and whatever file the agent writes next. `dibs secret` lets an agent use one without ever seeing it.

```bash
dibs secret set ASC_KEY                       # you: type it (nothing is shown), pipe it in, or --file path
dibs secret run ASC_KEY -- ./upload.sh        # an agent: $ASC_KEY is set for this one command
dibs secret run ASC_KEY --file -- ./upload.sh # $ASC_KEY is a file holding it, deleted when the command ends
dibs secret list                              # names, rules and last use, never values
dibs secret log ASC_KEY                       # every use: who, when, which command
dibs secret rules ASC_KEY --projects poker --ask each
dibs secret revoke ASC_KEY                    # deletes the value
```

`dibs secret run` combines with everything else: `dibs secret run ASC_KEY -- dibs run deploy -- ./ship.sh` takes its turn at deploy with the key set.

## What happens on a use

1. dibs checks the secret's rules: which projects (the repo's origin, or its folder name) and which agents may use it.
2. If an agent is asking and the rule says so, dibs asks you: once per session (the default), every time (`--ask each`), or never (`--ask never`). The question is `--needs-you`, so it reaches your phone, where you answer with Face ID. Only your answer counts: if another agent answers for you, the use is refused.
3. The command runs with `$NAME` set. Its output comes back with the value replaced by `[secret NAME]`.
4. The use goes in the log, refused or not, with who, when and the command. Never the value.

A refused use exits 78 and runs nothing. No answer within 30 minutes exits 75, like any wait: run it again to ask again.

## The one thing only you can do

Agents may do anything you can in dibs, on the record. Secrets are the exception: **approving a use, loosening a secret's rules and replacing a stored value are yours alone.** An agent that could hand itself a credential would make the rules pointless. Agents may store a new secret (better than leaving it in a chat), tighten the rules, and revoke; one that tries to replace a stored value gets exit 78 and nothing is stored.

## What the guard does

With at least one secret stored, the guard looks at every Bash command and file edit before it happens. One that holds a stored value is turned away with the `dibs secret run` line to use instead, so the value doesn't land in the transcript, the shell's history or a file. It also blanks values out of dibs's own event log.

It can only spot a value written out as is: a value that's base64-encoded, split up or URL-escaped gets past it. Values shorter than 8 characters aren't looked for at all, since they'd match ordinary text.

## Other machines

A secret never leaves this machine. A job sent elsewhere with `dibs run --anywhere` or `--on` from inside `dibs secret run` runs here instead (`--on` another machine is refused), and a job whose command holds a value is refused before anything is sent.

## Where the values live

- **macOS:** the login Keychain, through Apple's `security` tool. The value goes in on its standard input, never on a command line another process could read.
- **Linux and Windows:** `~/.dibs/vault.enc`, encrypted with AES-256-GCM. Its key is in `~/.config/dibs/vault.key` (mode 600), apart from `~/.dibs`, so a copy of `~/.dibs` alone opens nothing.

Beside them dibs keeps `~/.dibs/vault.json` (names, rules and the use log) and `~/.dibs/prints.json` (fingerprints, below). Neither holds a value.

## Threat model

**It protects against:** a credential ending up in an agent's transcript, a chat, the shell's history, a file in a repo, dibs's own logs or another machine; an agent using a credential outside the projects or agents you allowed; an agent using one without your say, when the rule asks you; and a use nobody can account for afterwards.

**It doesn't protect against:** a hostile program running as your user. Such a program can read the Keychain item the same way dibs does (the item trusts Apple's `security` tool), read the key file on Linux, or set the environment variables dibs uses to tell an agent from you. The command you run with a secret also gets the real value, and can do anything with it, including print it in a form the blanking doesn't recognise.

**Fingerprints:** to spot values without loading them, `prints.json` keeps each value's length, a keyed rolling hash and a salted SHA-256 cut to 64 bits. The file is readable by you alone, but anyone who can read it can test guesses offline, so a short, guessable value is weakly protected. Real credentials (random keys and tokens) are not at risk from this.
