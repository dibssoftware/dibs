// Who is calling, for the record. Agents may do everything the person can
// (answer questions, set hours, change the group of machines, override any
// job), so nothing here refuses anyone. What it does is name the caller in the
// event log and on the board, so the person can see which agent did what.
import { identity } from './proc.mjs';
import { event } from './events.mjs';
import { readPeople, several, personOf } from './people.mjs';

// Set in the environment of an agent's tool calls: Claude Code, Codex, Cursor,
// Gemini CLI, opencode, and the AI_AGENT convention several of them share.
export const AGENT_ENV = ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'AI_AGENT',
  'CODEX_SANDBOX', 'CODEX_THREAD_ID', 'CURSOR_AGENT', 'GEMINI_CLI', 'OPENCODE'];

// The caller: { name, agent, via, person, proof }. An agent goes by its session name (the one the
// board and SendMessage use); anyone else is the person. DIBS_VIA names the paired
// browser a page action came through (src/web.mjs sets it for relay calls), so the
// record says "the person via Safari on iPhone (remote ...)". An agent can't borrow it.
// With two or more people (src/people.mjs), a person goes by their name ("sam via ..."), and
// person is that name, or '' when dibs can't tell which of them is typing.
export function actor(env = process.env) {
  const id = identity();
  const agent = AGENT_ENV.some(k => env[k]) || !!id.spid;
  const via = !agent && typeof env.DIBS_VIA === 'string' && env.DIBS_VIA ? env.DIBS_VIA : null;
  const p = agent ? {} : readPeople();
  const person = several(p) ? personOf({ env, p })?.name || '' : null;
  const as = person ? person : person === '' ? 'a person here' : 'the person';
  return { agent, name: agent ? id.agent || id.who : via ? `${as} via ${via}` : as, ...(via && { via }), ...(person != null && { person }), ...(!agent && proofIn(env)) };
}

// DIBS_PROOF: the phone's signature on the call that runs this command (src/web.mjs sets it for a
// call src/relay.mjs checked). It's kept with the message or answer, and checked again where it's
// read (src/signed.mjs), so anyone can set it and only a real one counts.
function proofIn(env) {
  try { const x = JSON.parse(env.DIBS_PROOF || 'null'); return x && typeof x === 'object' && !Array.isArray(x) ? { proof: x } : {}; } catch { return {}; }
}

// One line in the event log for a change to the person's settings or the
// group of machines, naming who made it. Overrides of jobs log their own
// (src/override.mjs), with the job.
export function logChange(act, extra = {}) {
  const who = actor();
  event({ kind: 'override', act, ...extra, by: who.name, byAgent: who.agent, ...(who.via && { via: who.via }) });
}
