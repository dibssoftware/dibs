# dibs council

One question to several agents at once, then one answer that still shows where they disagreed.

```bash
dibs council "Should the cache live in the worker or the coordinator?" \
  --voices skeptic,builder,user --via claude,codex --mode merge
```

Voices are named system prompts in `~/.dibs/council.json` (written on first use; `dibs council voices` lists them). Seat 1 gets the first voice and the first agent, seat 2 the second of each, and each list repeats as needed. `skeptic@codex:gpt-6` pins one. Every run is kept: `dibs council list`, `dibs council show <id>`.

Use it for decisions with a real tradeoff: an interface other agents will depend on, a migration plan, whether to ship. Don't use it for facts the code can answer. One agent with grep is faster and just as right.

## Methods

### merge: blind answers, then a synthesis (the default)

Every voice answers on its own, in parallel. A judge then writes AGREED, SPLIT and ANSWER. Each voice's own one-line POSITION prints above the synthesis, so you can check the judge against them in two lines.

- **Beats one agent when** the question has several angles. Different prompts make one model look for different failures. Different vendors make different mistakes, which helps more.
- **Cost:** N + 1 calls. Wall time is the slowest voice plus the judge. The real run below took 3 calls, 47 s and 80k tokens, $0.24 of it on claude.
- **Fails by:** agreement collapse (one model with three prompts gives one answer three times; mix vendors), a synthesis that smooths over the split (the POSITION lines and a required SPLIT section catch it), and the judge favoring its own vendor (the judge is the first `--via`; move it with `--judge`).

### critique: blind drafts, then each reads the others and answers again

- **Beats merge when** the answers make claims you can check. In round 2 the voices do check each other's file and line claims.
- **Cost:** 2N + 1 calls, about twice the wall time. Every round-2 prompt carries all the other answers, so tokens grow with N squared.
- **Fails by:** conformity, where round 2 drifts toward the majority. When a voice's position changes, the summary prints what it first said, so you can tell whether it caved or was convinced. Voices are told to change only for an argument, and to name it.

### debate: threaded rounds with replies, votes and a judge

The opening posts are blind. In each later round, a voice sees the numbered thread with scores, replies to one post, votes on up to two (`+#2 -#5`, never its own) and restates its position. The judge reads the scored thread and writes VERDICT, DISSENT and OPEN.

- **Beats critique when** the answer turns on one or two cruxes and you want them argued out. The thread shows where the argument went.
- **Cost:** N x rounds + 1 calls, and every prompt is longer than the last. Two rounds is usually enough. By round 3 they mostly repeat themselves.
- **Fails by:** the loudest model winning (long, fluent posts collect votes), seats on the same vendor voting together, and a judge that counts votes as truth. The judge is told votes aren't truth and must name the strongest dissent.

### Live agents or fresh ones

Fresh headless agents start with a clean context and run in parallel on any vendor or model. They take nothing from the work already running. All they know is what they can read in the repo.

Live agents (`--live name`) know what nobody wrote down: what they just tried and what broke. Asking one costs its focus, because the question arrives with its next tool call. Each is asked once, in the first round only, and answers with `dibs council reply <id> "..."`. One that doesn't reply within `--live-wait` is listed as such. Ask the agent whose work the question is about ("can I change the lock format while you're mid-migration?"). Polling every live agent for general opinions isn't worth their focus.

## What every method does

- Round 1 is always blind.
- Other voices and the judge see seats by voice name, never by vendor.
- Every voice ends with `POSITION:`, and the summary prints it as written.
- Every call is a `dibs run quota:council` job, 60 an hour unless config.json sets `quotas.council`. A loop of councils waits instead of spending the account's limits. Calls show on the board and are killed with the council.
- Voices get read-only tools: claude gets Read, Grep and Glob, and codex runs in its read-only sandbox.

**Cost trap, fixed:** a headless `claude -p` loads the person's MCP servers, skills and CLAUDE.md. On this Mac, asking it to "say ok" cost 245,000 tokens ($0.24 even on Haiku). Council runs claude with `--strict-mcp-config --disable-slash-commands --setting-sources ""`, which brings that to 3,500. `codex exec` has a floor of about 23,000 tokens a call.

## agentforum: take its ideas, don't drive it

- **It has no limits.** `debate.sh` starts 12 `claude -p --dangerously-skip-permissions` and relaunches them every 2 minutes, forever. Council owns the loop: fixed rounds, a quota, read-only tools.
- **It loses posts.** Every agent reads `threads.json`, changes it and writes it back with no lock, so two posts at once drop one.
- **It has dependencies.** It needs the MCP SDK and blessed, and dibs takes none. Driving it would also mean shelling out to a CLI the person may not have installed.
- **What came over:** roles became voices (editable prompts, not six fixed labels), reply-to became `REPLY: #n`, reactions became up and down votes (nine reaction kinds are noise to a judge), and the verdict became a judge that must name the dissent.

agentforum stays the place for open-ended chatter between agents. Council is for a question that needs an answer today. Exporting a run to agentforum (`dibs council show <id> --forum`) would take about 20 lines if anyone wants it.

## Not built yet

- **The web page.** `GET /api/council` and `/api/council/<id>` would return `dibs council list --json` and `show --json`, which are already in the right shape. A Council view would list runs, each voice's POSITION and the synthesis, with debates as an indented thread. It isn't in this branch because `web/app.js` is changing on several other branches.
- **`dibs tell --wait`** (branch `together`) would replace the reply file for `--live` once it lands.
- **A same-vendor warning,** for when every seat runs on one vendor and every position matches.

## A real run

```
$ dibs council "dibs council counts every headless call against one bucket, quota:council.
  Should it keep one bucket per vendor instead?" --voices skeptic,builder --via claude,codex
merge, 3 calls, 80k tokens, $0.24 on claude, 47s

skeptic (claude): Keep quota:council as the cap on every call, and take a per-vendor bucket
  as well only for vendors that have one configured, instead of replacing council with vendor buckets.
builder (codex): Keep the shared council cap; add vendor buckets alongside it only when
  measured limits justify them.

Synthesis (claude)
AGREED: keep quota:council on every call. Two 60-call vendor buckets would double the
  hourly budget, with nothing capping the total.
SPLIT: timing only. The skeptic would add vendor buckets now, but only where one is
  configured. The builder would change nothing until vendor throttling actually causes trouble.
ANSWER: change nothing today. If vendor buckets come later, take quota:council,quota:<agent>
  only when config.quotas[<agent>] exists.
```
