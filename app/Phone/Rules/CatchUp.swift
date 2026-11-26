import Foundation

// While the person was away: what got done, what broke, what was decided without them, and
// who wrote, since they last had the app open. Plain facts dibs already has (each agent's
// task, today's finished runs, decisions, notes); nothing is written by a model.
enum CatchUp {
    // Away for less than this, there's nothing to catch up on: they just looked.
    static let minAway: TimeInterval = 15 * 60

    struct Line: Hashable {
        enum Kind: Hashable { case done, failed, decided, notes, ran }
        var kind: Kind
        var text: String
    }

    struct Summary: Hashable {
        var since: Date
        var lines: [Line]
        var isEmpty: Bool { lines.isEmpty }
    }

    static func summary(since: Date?, threads: [AgentThread], decisions: [Inbox.Decision], board: PageBoard?, now: Date = .now) -> Summary? {
        guard let since, now.timeIntervalSince(since) >= minAway else { return nil }
        let after = since.timeIntervalSince1970 * 1000
        var lines: [Line] = []

        // Tasks agents closed: "Done: release-2.4 (Ship build 214), search-index".
        let done = threads.compactMap { t -> String? in
            guard let k = t.task, k.done, k.at > after else { return nil }
            return k.name ?? Describe.headline(t) ?? t.name
        }
        if !done.isEmpty { lines.append(Line(kind: .done, text: "\(done.count) task\(done.count == 1 ? "" : "s") done: \(list(done))")) }

        // Runs that ended: the failures by name, the rest as a count.
        let runs = (board?.recent ?? []).filter { $0.at > after }
        let failed = runs.filter { !$0.ok }
        if !failed.isEmpty { lines.append(Line(kind: .failed, text: "\(failed.count) run\(failed.count == 1 ? "" : "s") failed: \(list(failed.map(\.title)))")) }
        let ok = runs.count - failed.count
        if ok > 0 { lines.append(Line(kind: .ran, text: "\(ok) run\(ok == 1 ? "" : "s") finished fine")) }

        let decided = decisions.filter { $0.at > after }
        if !decided.isEmpty {
            lines.append(Line(kind: .decided, text: "\(decided.count) decision\(decided.count == 1 ? "" : "s") made without you: \(list(decided.map(\.text)))"))
        }

        // Who wrote to the person, by agent: "4 notes from 2 agents".
        var writers = Set<String>(), notes = 0
        for t in threads {
            let n = t.messages.filter { $0.from == "agent" && $0.kind == "note" && $0.at > after }.count
            if n > 0 { notes += n; writers.insert(t.to) }
        }
        if notes > 0 {
            lines.append(Line(kind: .notes, text: "\(notes) note\(notes == 1 ? "" : "s") from \(writers.count == 1 ? "one agent" : "\(writers.count) agents")"))
        }
        return Summary(since: since, lines: lines)
    }

    // The first two by name, then how many more: "a, b and 3 more".
    static func list(_ names: [String]) -> String {
        let shown = names.prefix(2).map { Describe.firstLine($0, max: 40) }
        let rest = names.count - shown.count
        return shown.joined(separator: ", ") + (rest > 0 ? " and \(rest) more" : "")
    }
}
