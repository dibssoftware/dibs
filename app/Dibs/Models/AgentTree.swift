import Foundation

// Agents as the person thinks of them: each main agent (a Claude Code session, or an agent
// outside Claude Code) with its subagents under it. A subagent's thread names its session
// (`session`) and its main agent (`agent`), so it goes under the main agent of the same
// session, or, from a dibs that sends no session, the main agent of the same name. A
// subagent whose main agent has no thread still gets its group, headed by that name.
// The same rule as groupThreads in web/threads.js.
struct AgentGroup: Identifiable, Sendable {
    var id: String
    // The main agent's name, which `dibs tell` takes.
    var name: String
    // The main agent's own thread; nil when only its subagents have one.
    var main: AgentThread?
    // Heard from last first.
    var subs: [AgentThread]
    var last: Double
}

enum AgentTree {
    static func groups(_ threads: [AgentThread], desk: String? = nil) -> [AgentGroup] {
        var groups: [AgentGroup] = []
        let mains = threads.filter { !$0.isSub }
        for m in mains {
            groups.append(AgentGroup(id: key(m), name: m.agent, main: m, subs: [], last: m.last))
        }
        for s in threads where s.isSub {
            let i = groups.firstIndex { $0.id == key(s) }
                // An older dibs sends no session: the main agent of that name.
                ?? (s.session == nil ? groups.firstIndex { $0.name == s.agent && $0.main != nil } : nil)
            if let i {
                groups[i].subs.append(s)
                groups[i].last = max(groups[i].last, s.last)
            } else {
                groups.append(AgentGroup(id: key(s), name: s.agent, main: nil, subs: [s], last: s.last))
            }
        }
        for i in groups.indices { groups[i].subs.sort { $0.last > $1.last } }
        let isDesk = { (g: AgentGroup) in g.main.map { Chat.isDesk($0, desk) } ?? false }
        return groups.sorted { (isDesk($0) ? 1 : 0, $0.last) > (isDesk($1) ? 1 : 0, $1.last) }
    }

    // The groups flattened for a list: each main agent, then its subagents.
    static func ordered(_ threads: [AgentThread], desk: String? = nil) -> [AgentThread] {
        groups(threads, desk: desk).flatMap { ($0.main.map { [$0] } ?? []) + $0.subs }
    }

    // The main agent a handle like "web-app/tests#a5d81d" belongs to, or nil for a main agent's own.
    static func parent(of who: String) -> String? {
        guard let slash = who.firstIndex(of: "/"), slash != who.startIndex else { return nil }
        return String(who[..<slash])
    }

    static func key(_ t: AgentThread) -> String { t.session.map { "s:\($0)" } ?? "a:\(t.agent)" }

    // A subagent's own name, without its main agent's: "general-purpose" for
    // "web-app/general-purpose#a5d81d". A main agent's is its name.
    static func ownName(_ t: AgentThread) -> String {
        guard t.isSub else { return t.agent }
        let rest = t.to.dropFirst(t.agent.count + 1)
        return String(rest.split(separator: "#", maxSplits: 1).first ?? rest)
    }

    // What tells two subagents of the same kind apart: "a5d81d" for "web-app/general-purpose#a5d81d".
    static func tag(_ t: AgentThread) -> String? {
        guard t.isSub, let hash = t.to.lastIndex(of: "#") else { return nil }
        let tag = t.to[t.to.index(after: hash)...]
        return tag.isEmpty ? nil : String(tag)
    }
}

extension Array {
    // Each main agent's subagents moved up under it, keeping the order otherwise: for lists of
    // agents by handle ("web-app", "web-app/tests#a5d81d"), not threads.
    func nestedBy(_ who: (Element) -> String) -> [Element] {
        let mains = Set(map(who).filter { AgentTree.parent(of: $0) == nil })
        var out: [Element] = []
        for e in self where AgentTree.parent(of: who(e)).map({ !mains.contains($0) }) ?? true {
            out.append(e)
            out += filter { AgentTree.parent(of: who($0)) == who(e) }
        }
        return out
    }
}
