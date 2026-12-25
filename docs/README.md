# dibs documentation

**Using dibs?** One page has what you need: [the guide](guide.md).

The rest is reference, for your agents and for people looking inside.

**Setup**
- [install.md](install.md): installing, upgrading, removing, and what it writes where
- [windows.md](windows.md): what's missing there
- [The Mac app](../app/README.md)

**For agents.** They're told what they need when dibs is turned on. This is the detail.
- [reference.md](reference.md): every command, exit code and setting
- [agents.md](agents.md): everything an agent can do with dibs, by topic
- [questions.md](questions.md), [secrets.md](secrets.md), [council.md](council.md): asking you, using credentials unseen, asking each other
- [later.md](later.md), [files.md](files.md), [simulators.md](simulators.md): scheduled runs, file leases, private simulators
- [json.md](json.md): the output programs read

**How it works inside**
- [scheduling.md](scheduling.md): how a turn is decided, and what dibs promises
- [guard.md](guard.md): the hook that catches agents that forget
- [machines.md](machines.md): computers that share work: limits, tokens, sleeping VMs
- [relay.md](relay.md): how a phone or browser gets in, for a security review
- [benchmarks.md](benchmarks.md), [releasing.md](releasing.md): measurements, and how a version ships
