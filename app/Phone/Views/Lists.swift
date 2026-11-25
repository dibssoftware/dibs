import SwiftUI

// What needs the person: questions as tickets they can answer right here, then notes they
// haven't read. When nothing does, a calm line about what the Mac is doing.
struct NeedsYouView: View {
    @Environment(PhoneStore.self) private var store

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                StatusBanners()
                if !store.waiting.isEmpty, let limit = store.talkLine {
                    Text(limit).font(Typeface.footnote).foregroundStyle(Palette.ink2).padding(.horizontal, 4)
                }
                ForEach(store.waiting) { q in QuestionCard(q: q, compact: true) }
                if !store.notes.isEmpty {
                    Text("Notes")
                        .font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
                        .padding(.top, store.waiting.isEmpty ? 0 : 8)
                        .padding(.horizontal, 4)
                        .accessibilityAddTraits(.isHeader)
                    ForEach(store.notes) { n in
                        NavigationLink(value: Route.thread(n.thread)) { NoteRow(note: n) }
                            .buttonStyle(.plain)
                    }
                }
                if store.needsCount == 0 && store.loaded { Calm() }
                if !store.loaded && store.connectionLine == nil { ProgressView().frame(maxWidth: .infinity).padding(.top, 60) }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Palette.canvas)
        .refreshable { await store.refreshNow() }
        .navigationTitle(store.needsCount == 0 ? (store.loaded ? "Nothing needs you" : "Needs you") : "\(store.needsCount) need\(store.needsCount == 1 ? "s" : "") you")
        .toolbar { MacMenu() }
    }
}

// Nothing needs the person: say so first, then what's going on, so they can put the phone down.
private struct Calm: View {
    @Environment(PhoneStore.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(summary)
                .font(Typeface.title)
                .foregroundStyle(Palette.ink2)
                .fixedSize(horizontal: false, vertical: true)
            if let at = store.updated {
                Text("Checked \(at.formatted(date: .omitted, time: .shortened))")
                    .font(Typeface.footnote).foregroundStyle(Palette.ink3)
                    .padding(.top, 4)
            }
        }
        .padding(.top, 8)
        .padding(.horizontal, 4)
        .accessibilityElement(children: .combine)
    }

    private var summary: String {
        let working = store.groups.filter { g in ([g.main].compactMap { $0 } + g.subs).contains { $0.reach.hears } }.count
        let running = Jobs.running(store.board).count, waiting = Jobs.waiting(store.board).count
        var parts: [String] = []
        parts.append(working == 0 ? "No agent is at work" : working == 1 ? "1 agent is at work" : "\(working) agents are at work")
        if running + waiting > 0 {
            parts.append("\(running) job\(running == 1 ? "" : "s") running\(waiting > 0 ? ", \(waiting) in line" : "")")
        }
        return parts.joined(separator: ". ") + ". When one asks you something, it shows up here."
    }
}

// The hold on new jobs and the connection, when there's something to say.
struct StatusBanners: View {
    @Environment(PhoneStore.self) private var store
    var hold = true

    var body: some View {
        if let line = store.connectionLine {
            Banner(kind: .trouble, text: line.text, detail: line.detail, retry: line.retry ? { await store.refreshNow() } : nil)
        }
        if hold, let h = store.board?.halt {
            Banner(kind: .hold, text: Jobs.haltLine(h), detail: Jobs.haltDetail(h))
        }
    }
}

private struct NoteRow: View {
    let note: Inbox.Note

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HeadLine {
                AgentName(who: note.who)
            } trail: {
                Text(note.message.atDate, format: .relative(presentation: .named))
                    .font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
            Text(note.message.text)
                .font(Typeface.body).foregroundStyle(Palette.ink)
                .lineLimit(4)
                .multilineTextAlignment(.leading)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surface, in: .rect(cornerRadius: 18, style: .continuous))
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the conversation")
    }
}

// Every agent with a conversation: each session's main agent, its subagents under it on a
// line that joins them, the session heard from last first.
struct AgentsView: View {
    @Environment(PhoneStore.self) private var store

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                StatusBanners(hold: false)
                ForEach(store.groups) { g in GroupCard(group: g) }
                if store.groups.isEmpty && store.loaded {
                    Text("No agent has written to you yet. When one does, its conversation is here.")
                        .font(Typeface.body).foregroundStyle(Palette.ink2)
                        .padding(.top, 24).padding(.horizontal, 4)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Palette.canvas)
        .refreshable { await store.refreshNow() }
        .navigationTitle("Agents")
        .toolbar { MacMenu() }
    }
}

// One session: its main agent, then its subagents, joined by a line down the left.
private struct GroupCard: View {
    @Environment(PhoneStore.self) private var store
    let group: AgentGroup

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let main = group.main {
                NavigationLink(value: Route.thread(main.to)) { AgentRow(thread: main, sub: false) }
                    .buttonStyle(.plain)
            } else {
                // Only its subagents have written: the session's name heads them, with nothing to open.
                HStack {
                    Text(group.name).font(Typeface.headline).foregroundStyle(Palette.ink2)
                    Spacer()
                    Text("session").font(Typeface.footnote).foregroundStyle(Palette.ink3)
                }
                .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 4)
                .accessibilityAddTraits(.isHeader)
            }
            ForEach(group.subs) { t in
                NavigationLink(value: Route.thread(t.to)) { AgentRow(thread: t, sub: true) }
                    .buttonStyle(.plain)
            }
        }
        .padding(.bottom, group.subs.isEmpty ? 0 : 6)
        .background(Palette.surface, in: .rect(cornerRadius: 18, style: .continuous))
        .overlay(alignment: .topLeading) {
            // The line from the session down its subagents.
            if !group.subs.isEmpty {
                Capsule().fill(Palette.hairline).frame(width: 2)
                    .padding(.top, group.main == nil ? 40 : 34).padding(.bottom, 26).padding(.leading, 20)
                    .accessibilityHidden(true)
            }
        }
    }
}

private struct AgentRow: View {
    @Environment(PhoneStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    let thread: AgentThread
    let sub: Bool

    private var last: ThreadMessage? { thread.messages.last { $0.kind != "delivered" && !$0.fromDibs } }
    private var who: Inbox.Who { store.who(thread.to) }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Circle()
                .fill(thread.reach.hears ? Palette.working : Palette.ink3.opacity(0.45))
                .frame(width: sub ? 8 : 10, height: sub ? 8 : 10)
                .padding(.top, sub ? 6 : 6)
                .padding(.leading, sub ? 16 : 0)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                // At the accessibility sizes the name wraps instead of being cut, and the mark goes under it.
                let big = size.isAccessibilitySize
                let name = Text(who.name)
                    .font(sub ? Typeface.callout.weight(.semibold) : Typeface.headline)
                    .foregroundStyle(Palette.ink)
                    .lineLimit(big ? 3 : 1)
                let mark = HStack(spacing: 6) {
                    if sub { SubMark() }
                    if let tag = who.tag { Text(tag).font(Typeface.footnote.monospaced()).foregroundStyle(Palette.ink3).fixedSize() }
                }
                if big {
                    name
                    if sub { mark }
                } else {
                    HStack(alignment: .firstTextBaseline, spacing: 6) { name; mark }
                }
                (Text(Inbox.state(of: thread)).foregroundStyle(thread.reach.hears ? Palette.working : Palette.ink3)
                    + Text(", \(Span.ago(Date.now.timeIntervalSince(Date(ms: thread.last))))").foregroundStyle(Palette.ink3))
                .font(Typeface.footnote)
                .lineLimit(big ? 3 : 1)
                if let last {
                    Text(last.fromPerson ? "You: \(last.text)" : last.text)
                        .font(Typeface.callout).foregroundStyle(Palette.ink2)
                        .lineLimit(size.isAccessibilitySize ? 3 : 2)
                        .multilineTextAlignment(.leading)
                }
            }
            if thread.unread > 0 {
                Text("\(thread.unread)")
                    .font(Typeface.footnote.weight(.bold).monospacedDigit())
                    .foregroundStyle(.white)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Palette.accent, in: Capsule())
                    .padding(.top, 2)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, sub ? 10 : 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityHint("Opens the conversation")
    }

    private var label: String {
        var parts = [who.spoken, Inbox.state(of: thread)]
        if thread.unread > 0 { parts.append("\(thread.unread) unread") }
        if let last { parts.append(last.fromPerson ? "You said: \(last.text)" : last.text) }
        return parts.joined(separator: ". ")
    }
}
