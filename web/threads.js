'use strict';
// Agents as the person thinks of them: each main agent (a Claude Code session, or an agent
// outside Claude Code) with its subagents under it. A subagent's thread names its session and
// its main agent (`agent`), so it goes under the main agent of the same session, or, from a dibs
// that sends no session, the main agent of the same name. A subagent whose main agent has no
// thread still gets its group, headed by that name. The same rule as AgentTree in
// app/Dibs/Models/AgentTree.swift, which the Mac app and the iPhone app use.
(function (root) {
  const isSub = t => t.to !== t.agent && t.to.startsWith(`${t.agent}/`);
  const key = t => (t.session ? `s:${t.session}` : `a:${t.agent}`);

  // [{ id, name, main, subs, last }], the desk's first, then by the latest word in the group.
  function groupThreads(threads, desk) {
    const groups = [];
    for (const m of threads.filter(t => !isSub(t))) groups.push({ id: key(m), name: m.agent, main: m, subs: [], last: m.last });
    for (const s of threads.filter(isSub)) {
      const g = groups.find(x => x.id === key(s)) || (!s.session && groups.find(x => x.name === s.agent && x.main));
      if (g) { g.subs.push(s); g.last = Math.max(g.last, s.last); } else groups.push({ id: key(s), name: s.agent, main: null, subs: [s], last: s.last });
    }
    for (const g of groups) g.subs.sort((a, b) => b.last - a.last);
    const deskOf = g => (g.main && (g.main.desk || g.main.agent === desk || g.main.agent === 'desk') ? 1 : 0);
    return groups.sort((a, b) => deskOf(b) - deskOf(a) || b.last - a.last);
  }

  // A subagent's own name, without its main agent's ("general-purpose" for "web-app/general-purpose#a5d81d"),
  // and what tells two of the same kind apart ("a5d81d").
  function ownName(t) {
    if (!isSub(t)) return { name: t.agent, tag: null };
    const [name, tag] = t.to.slice(t.agent.length + 1).split('#');
    return { name, tag: tag || null };
  }

  // A subagent's kind in plain words, so the person knows what it may do: AgentAbout.kindLine in
  // app/Dibs/Models/AgentAbout.swift, which the apps use.
  const KIND = {
    Explore: 'Explorer: searches the code, changes nothing',
    Plan: 'Planner: works out the steps, changes nothing',
    'general-purpose': 'Helper: can read, edit and run anything',
    claude: 'Helper: can read, edit and run anything',
    'statusline-setup': "Sets up Claude Code's status line",
    fork: 'A copy of its lead, working on one part',
  };
  function kindLine(kind) {
    if (!kind) return '';
    if (KIND[kind]) return KIND[kind];
    // Plugin agents read "plugin:name".
    const name = kind.split(':').pop().replace(/-/g, ' ');
    return `${name.charAt(0).toUpperCase()}${name.slice(1)} agent`;
  }
  // "dibs on about", or just "dibs" on its main branch (AgentAbout.place in the apps).
  const place = a => (!a.project ? a.branch : a.branch && !['main', 'master'].includes(a.branch) ? `${a.project} on ${a.branch}` : a.project);
  // A "now" line older than this is from a turn that stopped; it no longer says what the agent is doing.
  const LIVE_MS = 10 * 60e3;

  // What the person's screens say about an agent, from the thread's about and task (dibs threads
  // --json). Anything the thread doesn't carry comes back empty, so its line just isn't drawn.
  function describe(t, now) {
    const a = t.about || {};
    const sub = isSub(t);
    const live = t.alive !== false && t.reach !== 'ended' && !a.finished;
    const title = a.title || (sub && a.brief) || '';
    const task = t.task && t.task.name ? t.task : null;
    return {
      title,
      // The brief, when the title line isn't already it.
      brief: sub && a.brief && a.brief !== title ? a.brief : '',
      facts: [place(a), a.model].filter(Boolean),
      started: a.started || null,
      live,
      finished: !!a.finished,
      kind: sub && a.kind ? a.kind : '',
      kindWords: sub ? kindLine(a.kind) : '',
      lead: sub ? a.lead || '' : '',
      asked: a.asked || '',
      doing: live && a.now && a.now.text && now - a.now.at < LIVE_MS ? a.now : null,
      task,
      // How the task stands against its due time: due (with time left), overdue, done, or open with no due time.
      taskDue: !task ? '' : task.state === 'done' ? 'done' : task.state === 'overdue' || (task.eta && task.eta < now) ? 'overdue' : task.eta ? 'due' : 'open',
    };
  }

  root.dibsThreads = { groupThreads, ownName, isSub, describe };
})(typeof window !== 'undefined' ? window : globalThis);
