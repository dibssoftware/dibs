// dibs halt: every agent here holds off starting new work for a while. On 2026-11-24 the person
// wanted every agent to stop for 7 minutes and had to ask one agent to relay that to each of the
// others in turn. Until it lifts, no new dibs job starts on this machine (src/schedule.mjs decide:
// a run or hold waits in line, as for any other wait); jobs already running go on. It's the
// state's optional halt field, { at, until, reason, by? }, dropped by the first state read past
// until (src/state.mjs reap), and every running agent hears of it in one message (src/talk.mjs tellAll).
import { withState, peek } from './state.mjs';
import { halted, haltUntil, haltBy } from './schedule.mjs';
import { actor, logChange } from './owner.mjs';
import { tellAll, toldLine } from './talk.mjs';
import { deadline, ms, die, now, dur } from './util.mjs';

const USAGE = 'dibs halt --for 7m -m "why" (or --until 14:30; with no time, until dibs halt off)';

// What an agent hears, and the person reads back, about a halt h.
const heldLine = h => `No new dibs job starts on this machine ${haltUntil(h)} (set by ${haltBy(h)}).`;
const heldText = h => `${heldLine(h)} Jobs already running go on. Anything you start now waits in line and starts by itself when it lifts.`;

export function halt(args) {
  const o = { words: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i], next = () => args[++i] ?? die(`${a} needs a value. Use: ${USAGE}`);
    if (a === '-m' || a === '--msg') o.reason = next().trim();
    else if (a === '--for') o.until = now() + ms(next());
    else if (a === '--until') o.until = deadline(next());
    else if (a === '--json') o.json = true;
    else if (a.startsWith('-')) die(`unknown flag ${a}. Use: ${USAGE}`);
    else o.words.push(a);
  }
  if (o.words[0] === 'off' && o.words.length === 1) return lift(args, o);
  if (o.words.length) die(`dibs halt takes no words but off. Use: ${USAGE}, or dibs halt off`);
  if (o.reason == null && o.until == null) return show(o);
  if (o.until != null && !(o.until > now())) die(`that time has already passed. Use: ${USAGE}`);
  const who = actor();
  // Every agent here stops for it, so they hear why. The person may skip it.
  if (who.agent && !o.reason) die(`say why with -m, which every agent sees: ${USAGE}`);
  const h = { at: now(), until: o.until ?? null, ...(o.reason && { reason: o.reason }), ...((who.agent || who.via || who.person != null) && { by: who.name }), ...(who.person != null && { byPerson: true }) };
  withState(s => { s.halt = h; });
  logChange('halt', { until: h.until, ...(h.reason && { reason: h.reason }) });
  const told = tellAll(heldText(h), 'halt', args);
  if (o.json) return console.log(JSON.stringify({ halt: h, told }));
  console.log(`${heldLine(h)}${h.until != null ? ` That's ${dur(h.until - now())} from now.` : ''} Jobs already running go on.`);
  console.log(told.length ? toldLine(told) : 'No agent is running here now, so nobody was told.');
  console.log('Lift it sooner: dibs halt off');
}

function lift(args, o) {
  const had = withState(s => { const h = halted(s); delete s.halt; return h; });
  if (!had) {
    if (o.json) return console.log(JSON.stringify({ halt: null, told: [] }));
    die('No hold on new jobs is on, so there was nothing to lift.', 1);
  }
  logChange('halt off', o.reason ? { reason: o.reason } : {});
  const told = tellAll(`The hold on new dibs jobs is lifted (by ${actor().name}${o.reason ? `: "${o.reason}"` : ''}). Jobs start again as usual.`, 'halt', args);
  if (o.json) return console.log(JSON.stringify({ halt: null, lifted: had, told }));
  console.log(`Lifted: new jobs start again. ${told.length ? toldLine(told) : 'No agent is running here now, so nobody was told.'}`);
}

function show(o) {
  const h = halted(peek());
  if (o.json) return console.log(JSON.stringify({ halt: h }));
  console.log(h ? `${heldText(h)}\nLift it: dibs halt off` : `No hold on new jobs. Hold every new job for a while: ${USAGE}`);
}
