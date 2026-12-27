# dibs --json: the layout programs read

dibs prints sentences for people. Programs, and agents that want facts instead of sentences, read `--json`. This page is that layout. `dibs help json` prints it.

Every object below carries `schema: 1`. A field documented here keeps its name and meaning while `schema` is 1; dibs may add fields at any time, so ignore the ones you don't know. If a documented field is ever renamed or dropped, `schema` goes up.

Conventions:

- Times are milliseconds since 1970 (`...At`). Durations are milliseconds (`...Ms`).
- A field that doesn't apply is `null`, never missing.
- `agent` is the session name the board shows, the same name `dibs tell` and SendMessage use.
- Older keys (`held`, `waiting`, `res`, `who`, `purpose`, `prio`, `enq`, `start`, `waited`, `code`) are still printed beside the new ones for programs that read them. New code should read `jobs`.

## A job

Every command that prints jobs prints them in this shape, whatever state they're in.

| field | type | meaning |
|---|---|---|
| `id` | number | the job number: what `dibs stop`, `dibs boost`, `dibs pause` and `--after` take |
| `state` | string | `waiting`, `running`, `paused` or `done` |
| `kind` | string | `run` (a command) or `hold` (a reservation from `dibs hold`) |
| `resource` | string | the resources as you'd type them, comma-separated: `sim,xcode-build` |
| `resources` | array | the same, one per entry, file leases as full paths |
| `agent` | string | whose job it is |
| `label` | string or null | the subagent label (`--as`), if any |
| `what` | string or null | what the job does: its `-m` words, or words dibs made from what it knows when there were none |
| `declared` | boolean | true when `what` is the agent's own `-m` |
| `cmd` | string or null | the command; null for a hold |
| `priority` | string | `urgent`, `high`, `normal`, `low` or `idle` |
| `mine` | boolean | true when the job is the calling session's |
| `place` | number or null | its place in line, 1 first; null unless waiting |
| `queuedAt` | number or null | when it got in line |
| `startedAt` | number or null | when it started; null while waiting |
| `endedAt` | number or null | when it ended; null until done |
| `waitedMs` | number or null | how long it waited (so far, while waiting) |
| `ranMs` | number or null | how long it has run, not counting time paused; null while waiting, and when it never started |
| `exitCode` | number or null | the command's exit code; null until done |
| `expectStartAt` | number or null | dibs's forecast of its start; null when unknown or not waiting |
| `expectEndAt` | number or null | when a hold expires, or a run's forecast end from its past runs; null when unknown |
| `blockedBy` | string or null | which rule holds a waiter back: `slot`, `ahead`, `mem`, `load`, `disk`, `files`, `halt`, ... |
| `blocked` | string or null | the same in words: `behind web-app`, `blocked by mem` |
| `keptUntil` | number or null | a place kept after its wait gave up (exit 75): running the same command again before this picks it up |
| `paused` | string or null | why a paused job is paused: `paused by web-app`, `paused: memory pressure` |
| `by` | string or null | the agent that boosted, lowered or stopped it, when one did |

## `dibs --json`

The board. `dibs status --json` prints the same.

| field | type | meaning |
|---|---|---|
| `schema` | number | 1 |
| `jobs` | array of job | every job on this machine: running and paused, then waiting in queue order |
| `machine.memFree` | number | percent of memory free |
| `machine.diskFree` | number or null | free disk in bytes |
| `machine.load` | number | the load average |
| `limits` | string | the board's Limits line |
| `hold` | string | what holds every new job back, or '' when nothing does |
| `halt` | object or null | a `dibs halt` in force |
| `questions` | number | open questions waiting for the person |
| `notes` | number | agents' notes the person hasn't read |
| `alerts` | array | what's wrong, each with its fix (as `dibs alerts --json`); `facts` are what the page makes the person's words from |
| `held` | array | older view of the running and paused jobs: the raw lease records |
| `waiting` | array | older view of the waiting jobs: the raw queue entries with `place` |

## `dibs why --json`

Your waits, each with the sentences plain `dibs why` prints and how its place in line was worked out.

| field | type | meaning |
|---|---|---|
| `schema` | number | 1 |
| `waiting` | boolean | true when you're waiting for anything |
| `jobs` | array of job | your waits, each with `why` and `rank` added |
| `jobs[].why` | array | the sentences plain `dibs why` prints for it |
| `jobs[].rank` | array | what moved its place in line |
| `jobs[].rank[].reason` | string | the cause: a priority (`high`), `short job`, `long job`, `deadline`, `recent use`, `let ahead`, `quick`, `holds sim` |
| `jobs[].rank[].aheadMs` | number | how far that moved it ahead in line; below 0 moved it back |
| `holding` | array of job | what you hold or are running now |

## `dibs mine --json`

What you hold and wait for. Exits 1 when that's nothing.

| field | type | meaning |
|---|---|---|
| `schema` | number | 1 |
| `jobs` | array of job | your jobs, running and paused first |
| `held` | array | older view: your raw lease records |
| `waiting` | array | older view: your raw queue entries |

## `dibs jobs --json`

Every job on this machine now, then the ones that ended in the last hour (`--since 3h` for longer), newest first, with their exit codes.

| field | type | meaning |
|---|---|---|
| `schema` | number | 1 |
| `jobs` | array of job | every job, in any state |

## `dibs run --json`

With `--json` on `dibs run`, or `DIBS_JSON=1` in its environment, the run's end line is followed by one more line on stderr: the same end as JSON, the last thing dibs writes. Your command's own output is untouched. A wait that gives up (75) or a refusal (78, 2) prints no end; its exit code says what happened. Nor, yet, does a run sent to another machine (`--anywhere`, `--on`).

```
dibs: "login tests" failed (exit 1) after 41s. #26566
{"schema":1,"kind":"end","started":true,"job":{"id":26566,"state":"done","exitCode":1,...}}
```

| field | type | meaning |
|---|---|---|
| `schema` | number | 1 |
| `kind` | string | `end` |
| `started` | boolean | false when the command never started (exit 127) |
| `job` | job | the job, `state` `done` |

## `dibs questions --json`

| field | type | meaning |
|---|---|---|
| `schema` | number | 1 |
| `questions` | array | open questions first, by priority then age, then answered ones |
| `questions[].id` | number | what `dibs answer` takes |
| `questions[].state` | string | `open`, `answered`, `dismissed`, `expired`, or `decided` (an agent's own call on a two-way door, or a standing rule's) |
| `questions[].text` | string | the question |
| `questions[].options` | array or null | the choices, if any |
| `questions[].who` | string | who asked: the name the board shows |
| `questions[].agent` | string or null | the asking agent's session name; null outside an agent session |
| `questions[].asked` | number | when it was asked |
| `questions[].answer` | string or null | the answer |
| `questions[].answeredAt` | number or null | when it was answered |
| `questions[].waiting` | boolean | true while its asker waits on the answer (`--wait`) |
| `open` | number | how many are open |
| `hours` | object or null | the person's hours (`dibs hours`) |

## `dibs threads --json`

One thread per agent: its notes, questions, and the person's messages.

| field | type | meaning |
|---|---|---|
| `schema` | number | 1 |
| `threads` | array | newest activity first |
| `threads[].agent` | string | the agent's name |
| `threads[].to` | string | the name `dibs tell` reaches it by |
| `threads[].alive` | boolean | true while its session runs |
| `threads[].reach` | string | how a message would reach it now: `listening`, `working`, `idle`, `command` or `ended` |
| `threads[].unread` | number | its lines the person hasn't read |
| `threads[].last` | number | when the thread last changed |
| `threads[].messages` | array | oldest first |
| `threads[].messages[].id` | string | `m12` for a message, `q4` for a question, `q4a` for its answer |
| `threads[].messages[].at` | number | when |
| `threads[].messages[].from` | string | `agent` or `person` |
| `threads[].messages[].kind` | string | `note`, `message`, `question`, `answer`, `decided`, ... |
| `threads[].messages[].text` | string | the words |
| `desk` | string or null | the agent that answers the person's chat, if one is set |
| `needsYou` | number | open questions waiting for the person |

## `dibs disk --json`

Who fills the disk, as last measured.

| field | type | meaning |
|---|---|---|
| `schema` | number | 1 |
| `at` | number | when it was measured |
| `free` | number or null | free disk in bytes |
| `floor` | number | under this much free, nothing new starts (`minDisk`) |
| `share` | number | each running session's share in bytes |
| `sessions` | number | sessions running |
| `rows` | array | biggest first |
| `rows[].agent` | string or null | the session's agent |
| `rows[].session` | string or null | its Claude Code session id |
| `rows[].live` | boolean | true while the session runs |
| `rows[].bytes` | number | everything it fills |
| `rows[].scratch` | number | of which its temp scratch folder |
| `rows[].dirs` | array | folders it marked with `dibs disk add`, each `{path, bytes}` |

`dibs disk list --json` prints `schema`, `dirs` (the marked folders) and `cleared` (the ones deleted).

## `dibs history --json`

What happened over a span (`--since 7d` by default).

| field | type | meaning |
|---|---|---|
| `schema` | number | 1 |
| `since` | number | the span's start |
| `until` | number | its end |
| `resources` | object | one entry per resource, keyed by its name |
| `resources{}.busyMs` | number | time anything held it |
| `resources{}.waits` | number | waits that ended in the span |
| `resources{}.waitMs` | number | time spent waiting for it |
| `resources{}.p50WaitMs` | number or null | the median wait |
| `resources{}.p90WaitMs` | number or null | 9 in 10 waits were shorter |
| `resources{}.timeouts` | number | waits that gave up (exit 75) |
| `agents` | object | one entry per agent, keyed by its name |
| `agents{}.runs` | number | jobs it started |
| `agents{}.holdMs` | number | time it held resources |
| `agents{}.waitMs` | number | time it waited |
| `agents{}.timeouts` | number | its waits that gave up |
| `hourly` | array | one entry per hour |
| `hourly[].hour` | number | the hour's start |
| `hourly[].waiting` | number | the most jobs waiting at once |
| `hourly[].held` | number | the most jobs running at once |
| `events` | array | the newest 2000 events, oldest first |
| `events[].at` | number | when |
| `events[].kind` | string | `start`, `end`, `wait`, `timeout`, `left`, `pause`, `resume`, `override`, ... |
| `events[].id` | number or null | the job, when the event is about one |
| `events[].who` | string or null | whose job |
