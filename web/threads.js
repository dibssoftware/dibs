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

  root.dibsThreads = { groupThreads, ownName, isSub };
})(typeof window !== 'undefined' ? window : globalThis);
