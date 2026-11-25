import SwiftUI

// What an agent is and is doing, from its thread's about and task: the same lines the page draws
// (describe in web/threads.js). A field the thread doesn't carry is a line that isn't drawn.
struct AgentFacts {
    let thread: AgentThread
    let now: Date

    // A step older than this is from a turn that stopped; it no longer says what the agent is doing.
    static let stepFresh: TimeInterval = 10 * 60

    private var about: AgentAbout? { thread.about }
    var live: Bool { thread.alive && thread.reach != .ended && about?.finished != true }
    var finished: Bool { about?.finished == true }
    var headline: String? { about?.headline }
    var asked: String? { about?.asked.flatMap { $0.isEmpty ? nil : $0 } }
    var kindLine: String? { thread.isSub ? AgentAbout.kindLine(about?.kind) : nil }
    var lead: String? { thread.isSub ? about?.lead.flatMap { $0.isEmpty ? nil : $0 } : nil }
    // The brief, when the headline isn't already it.
    var brief: String? { thread.isSub && about?.brief != headline ? about?.brief : nil }

    var running: String? {
        guard let started = about?.started else { return nil }
        let t = now.timeIntervalSince(Date(ms: started))
        return live ? "running \(AgentAbout.span(t))" : "started \(Span.ago(t))"
    }

    // "dibs on about · Opus 5.5 · running 2h 14m".
    var facts: String? {
        let parts = [about?.place, about?.model, thread.isSub ? (finished ? "finished" : nil) : running].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    var doing: AgentAbout.Now? {
        guard live, let step = about?.now, !step.text.isEmpty else { return nil }
        guard let at = step.at else { return step }
        return now.timeIntervalSince(Date(ms: at)) < Self.stepFresh ? step : nil
    }

    var task: AgentTask? {
        guard let k = thread.task, !(k.name ?? "").isEmpty || !k.text.isEmpty else { return nil }
        return k
    }

    // The task's due time as it stands. Overdue is the only loud one.
    var taskWhen: (text: String, late: Bool)? {
        guard let k = task else { return nil }
        if k.done { return ("done \(Span.ago(now.timeIntervalSince(Date(ms: k.at))))", false) }
        let eta = k.eta.map(Date.init(ms:))
        if k.overdue || eta.map({ $0 < now }) == true {
            return (eta.map { "overdue \(Span.short(ms: now.timeIntervalSince($0) * 1000))" } ?? "overdue", true)
        }
        if let eta { return ("due in \(Span.short(ms: eta.timeIntervalSince(now) * 1000))", false) }
        return ("posted \(Span.ago(now.timeIntervalSince(Date(ms: k.at))))", false)
    }
}

// Under an agent's name in the Messages list: its headline, its facts (or a subagent's kind),
// what it's doing now, and its open task. One line each, cut to the row.
struct AgentRowLines: View {
    let facts: AgentFacts

    var body: some View {
        if let h = facts.headline {
            Text(h)
                .font(Typeface.small)
                .foregroundStyle(Palette.ink)
                .lineLimit(1)
        }
        if let meta = facts.thread.isSub ? [facts.kindLine, facts.finished ? "finished" : nil].compactMap({ $0 }).joined(separator: " · ") : facts.facts, !meta.isEmpty {
            Text(meta)
                .font(Typeface.small)
                .foregroundStyle(Palette.ink3)
                .lineLimit(1)
        }
        if let step = facts.doing { AgentStep(step: step, now: facts.now) }
        if let k = facts.task, !k.done { AgentTaskLine(task: k, when: facts.taskWhen, wraps: false) }
    }
}

// What the agent's newest turn is doing, with a green dot, and how long ago it started it.
struct AgentStep: View {
    let step: AgentAbout.Now
    let now: Date

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Space.xs + 2) {
            Circle().fill(Palette.working).frame(width: 6, height: 6).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
            Text(step.text)
                .font(Typeface.small)
                .foregroundStyle(Palette.ink2)
                .lineLimit(1)
            Spacer(minLength: Space.xs)
            if let at = step.at {
                Text(Span.ago(now.timeIntervalSince(Date(ms: at))))
                    .font(Typeface.small)
                    .foregroundStyle(Palette.ink3)
                    .fixedSize()
            }
        }
    }
}

// The progress task: its name, its last word, and when it's due (overdue in red).
struct AgentTaskLine: View {
    let task: AgentTask
    let when: (text: String, late: Bool)?
    let wraps: Bool

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Space.s) {
            Text("\(Text(task.name ?? "task").fontWeight(.semibold).foregroundStyle(Palette.ink))\(task.text.isEmpty ? "" : " \(task.text)")")
                .font(Typeface.small)
                .foregroundStyle(Palette.ink2)
                .lineLimit(wraps ? nil : 1)
                .fixedSize(horizontal: false, vertical: wraps)
            Spacer(minLength: Space.xs)
            if let when {
                Text(when.text)
                    .font(Typeface.small.weight(when.late ? .semibold : .regular))
                    .foregroundStyle(when.late ? Palette.failed : Palette.ink3)
                    .fixedSize()
            }
        }
    }
}

// The head of an open conversation, under the agent's name: what it is, what it was asked
// (two lines until opened), what it's doing and its task.
struct AgentAboutCard: View {
    let facts: AgentFacts
    @State private var open = false

    var body: some View {
        let kind = [facts.kindLine.map { "\($0)." }, facts.lead.map { "Started by \($0)." }].compactMap { $0 }.joined(separator: " ")
        VStack(alignment: .leading, spacing: 3) {
            if let h = facts.headline {
                Text(h)
                    .font(Typeface.headline)
                    .foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let f = facts.facts { line(f) }
            if !kind.isEmpty { line(kind) }
            if let b = facts.brief { line("Brief: \(b)") }
            if let step = facts.doing { AgentStep(step: step, now: facts.now).padding(.top, 2) }
            if let k = facts.task { AgentTaskLine(task: k, when: facts.taskWhen, wraps: true) }
            if let asked = facts.asked {
                Text("\(Text("Asked: ").fontWeight(.semibold))\(asked)")
                    .font(Typeface.small)
                    .foregroundStyle(Palette.ink2)
                    .lineLimit(open ? nil : 2)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .padding(.top, Space.xs)
                if asked.count > 160 || asked.contains("\n") {
                    Button(open ? "Less" : "Show all") { open.toggle() }
                        .buttonStyle(.link)
                        .font(Typeface.small)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func line(_ s: String) -> some View {
        Text(s)
            .font(Typeface.small)
            .foregroundStyle(Palette.ink3)
            .fixedSize(horizontal: false, vertical: true)
    }

    // Whether there's anything to show, so an agent dibs knows nothing about gets no empty card.
    static func shows(_ f: AgentFacts) -> Bool {
        f.headline != nil || f.facts != nil || f.kindLine != nil || f.doing != nil || f.task != nil || f.asked != nil
    }
}
