import SwiftUI

// What needs the person, the most urgent first: questions (an agent stopped on one at the
// top), alerts that hold someone up, work nobody took, notes they haven't read. Then the
// choices agents made without asking, to look over. When nothing needs them, a calm line.
struct NeedsYouView: View {
    @Environment(PhoneStore.self) private var store

    private var needs: Inbox.Needs {
        Inbox.needs(store.questions, threads: store.threads?.threads ?? [], seen: store.seen, board: store.board)
    }

    var body: some View {
        let n = needs
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                StatusBanners()
                if !n.questions.isEmpty {
                    SectionHead(title: "Questions", count: n.questions.count, top: 0)
                    if let limit = store.talkLine {
                        Text(limit).font(Typeface.footnote).foregroundStyle(Palette.ink2).padding(.horizontal, 4)
                    }
                    ForEach(n.questions) { q in QuestionCard(q: q, compact: true) }
                }
                if !n.alerts.isEmpty {
                    SectionHead(title: "Alerts", count: n.alerts.count, top: n.questions.isEmpty ? 0 : 8)
                    ForEach(n.alerts) { a in UrgentAlertCard(alert: a) }
                }
                if let more = otherAlerts(n) { Text(more).font(Typeface.footnote).foregroundStyle(Palette.ink3).padding(.horizontal, 4) }
                if !n.handoffs.isEmpty {
                    SectionHead(title: "Handed over, not taken", count: n.handoffs.count)
                    ForEach(n.handoffs) { h in HandoffCard(h: h) }
                }
                if !n.notes.isEmpty {
                    SectionHead(title: "Unread", count: n.notes.count)
                    ForEach(n.notes) { note in
                        NavigationLink(value: Route.thread(note.thread)) { NoteRow(note: note) }
                            .buttonStyle(.plain)
                    }
                }
                if n.count == 0 && store.loaded { Calm() }
                if !n.decisions.isEmpty { decided(n.decisions) }
                if !store.loaded && store.connectionLine == nil { ProgressView().frame(maxWidth: .infinity).padding(.top, 60) }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Palette.canvas)
        .refreshable { await store.refreshNow() }
        .navigationTitle(n.count == 0 ? (store.loaded ? "Nothing needs you" : "Needs you") : "\(n.count) need\(n.count == 1 ? "s" : "") you")
        .toolbar { MacMenu() }
    }

    // Alerts that aren't urgent live on the Mac tab: say how many, so none goes unseen.
    private func otherAlerts(_ n: Inbox.Needs) -> String? {
        let rest = (store.board?.alertCount ?? 0) - n.alerts.count
        guard rest > 0 else { return nil }
        return "\(rest) more alert\(rest == 1 ? "" : "s") on the \(store.current?.title ?? "Mac") tab."
    }

    private func decided(_ list: [Inbox.Decision]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionHead(title: "Decided without you", count: list.count, top: 12)
            VStack(spacing: 0) {
                ForEach(Array(list.enumerated()), id: \.element.id) { i, d in
                    if i > 0 { Rectangle().fill(Palette.hairline).frame(height: 1).padding(.leading, 16) }
                    NavigationLink(value: Route.thread(d.thread)) { DecisionRow(d: d) }.buttonStyle(.plain)
                }
            }
            .background(Palette.surface, in: .rect(cornerRadius: 18, style: .continuous))
            Text("Each is one it could undo. To change one, message the agent.")
                .font(Typeface.footnote).foregroundStyle(Palette.ink3).padding(.horizontal, 4)
        }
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
        if hold, let h = store.board?.halt { HoldBanner(halt: h) }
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
// line that joins them, the session heard from last first. Sessions that have ended fold
// under Earlier. At the top, what reaches every agent at once.
struct AgentsView: View {
    @Environment(PhoneStore.self) private var store
    @State private var show: Inbox.Show = .all
    @State private var search = ""
    @State private var earlierOpen = false

    var body: some View {
        let (now, earlier) = Inbox.agentGroups(store.groups, show: show, search: search)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                StatusBanners()
                if store.loaded { AgentsControls() }
                if !store.groups.isEmpty {
                    Picker("Show", selection: $show) {
                        ForEach(Inbox.Show.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .padding(.top, 4)
                }
                ForEach(now) { g in GroupCard(group: g) }
                if !earlier.isEmpty { earlierList(earlier) }
                if now.isEmpty && earlier.isEmpty && store.loaded { empty }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Palette.canvas)
        .refreshable { await store.refreshNow() }
        .navigationTitle("Agents")
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .automatic), prompt: "Name, project or task")
        .toolbar { MacMenu() }
    }

    // Folded unless the person opens it or is searching: ended sessions are history.
    private func earlierList(_ list: [AgentGroup]) -> some View {
        let open = earlierOpen || !search.isEmpty
        return VStack(alignment: .leading, spacing: 12) {
            Button { withAnimation(.snappy) { earlierOpen.toggle() } } label: {
                HStack(spacing: 6) {
                    Text("Earlier").font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
                    Text("\(list.count)").font(Typeface.footnote.monospacedDigit()).foregroundStyle(Palette.ink3)
                    Spacer()
                    Image(systemName: "chevron.right").font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink3)
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
                .padding(.horizontal, 4).padding(.top, 10)
                .frame(minHeight: 36)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Earlier, \(list.count) ended session\(list.count == 1 ? "" : "s")")
            .accessibilityValue(open ? "shown" : "hidden")
            if open { ForEach(list) { g in GroupCard(group: g) } }
        }
    }

    @ViewBuilder private var empty: some View {
        let text = store.groups.isEmpty ? "No agent has written to you yet. When one does, its conversation is here."
            : !search.isEmpty ? "No agent matches \"\(search)\"." : show == .ended ? "No agent has ended." : "No agent is \(show.title.lowercased()) right now."
        Text(text).font(Typeface.body).foregroundStyle(Palette.ink2).padding(.top, 24).padding(.horizontal, 4)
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
    private var big: Bool { size.isAccessibilitySize }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Circle()
                .fill(thread.reach.hears ? Palette.working : Palette.ink3.opacity(0.45))
                .frame(width: sub ? 8 : 10, height: sub ? 8 : 10)
                .padding(.top, 6)
                .padding(.leading, sub ? 16 : 0)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                nameLine
                if let headline = Describe.headline(thread) {
                    Text(headline)
                        .font(Typeface.callout)
                        .foregroundStyle(Palette.ink)
                        .lineLimit(big ? 4 : 2)
                        .multilineTextAlignment(.leading)
                }
                if let line = sub ? AgentAbout.kindLine(thread.about?.kind) : Describe.facts(thread) {
                    Text(line).font(Typeface.footnote).foregroundStyle(Palette.ink3).lineLimit(big ? 3 : 1)
                }
                stateLine
                if let task = Describe.task(thread) { TaskBox(task: task) }
                ForEach(Describe.jobs(thread, board: store.board), id: \.self) { j in
                    Label(j, systemImage: "gearshape.2")
                        .font(Typeface.footnote).foregroundStyle(Palette.ink2)
                        .labelStyle(TightLabel())
                }
                if let last {
                    Text(last.fromPerson ? "You: \(last.text)" : last.text)
                        .font(Typeface.callout).foregroundStyle(Palette.ink2)
                        .lineLimit(big ? 3 : 2)
                        .multilineTextAlignment(.leading)
                        .padding(.top, 2)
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

    // At the accessibility sizes the name wraps instead of being cut, and the mark goes under it.
    @ViewBuilder private var nameLine: some View {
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
            if sub || who.tag != nil { mark }
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 6) { name; mark }
        }
    }

    // What it's doing this minute when it's at work; otherwise its state and when it was last heard.
    @ViewBuilder private var stateLine: some View {
        if let now = Describe.now(thread) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: "waveform").font(Typeface.label).foregroundStyle(Palette.working)
                    .symbolEffect(.variableColor.iterative, options: .repeating)
                    .accessibilityHidden(true)
                (Text(now.text).foregroundStyle(Palette.ink)
                    + Text(now.at.map { " · \(Span.ago(Date.now.timeIntervalSince(Date(ms: $0))))" } ?? "").foregroundStyle(Palette.ink3))
                    .font(Typeface.footnote)
                    .lineLimit(big ? 3 : 1)
            }
        } else {
            (Text(Inbox.state(of: thread)).foregroundStyle(thread.reach.hears ? Palette.working : Palette.ink3)
                + Text(", \(Span.ago(Date.now.timeIntervalSince(Date(ms: thread.last))))").foregroundStyle(Palette.ink3))
            .font(Typeface.footnote)
            .lineLimit(big ? 3 : 1)
        }
    }

    private var label: String {
        var parts = [who.spoken]
        if let h = Describe.headline(thread) { parts.append(h) }
        if sub, let k = AgentAbout.kindLine(thread.about?.kind) { parts.append(k) }
        if !sub, let f = Describe.facts(thread) { parts.append(f.replacingOccurrences(of: " · ", with: ", ")) }
        parts.append(Describe.now(thread).map { "Now: \($0.text)" } ?? Inbox.state(of: thread))
        if let t = Describe.task(thread) { parts.append("Task \(t.name ?? ""): \(t.text)\(t.due.map { ", \($0)" } ?? "")") }
        parts += Describe.jobs(thread, board: store.board)
        if thread.unread > 0 { parts.append("\(thread.unread) unread") }
        if let last { parts.append(last.fromPerson ? "You said: \(last.text)" : last.text) }
        return parts.joined(separator: ". ")
    }
}

// The progress task an agent said it's on: its name, its latest post, when it's due.
struct TaskBox: View {
    let task: Describe.Task

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text((task.name ?? "task").uppercased())
                    .font(Typeface.label).tracking(0.5)
                    .foregroundStyle(Palette.ink2)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if let due = task.due {
                    Text(due).font(Typeface.label)
                        .foregroundStyle(task.late ? Palette.accent : task.done ? Palette.working : Palette.ink3)
                        .lineLimit(1)
                }
            }
            Text(task.text)
                .font(Typeface.footnote).foregroundStyle(Palette.ink)
                .lineLimit(3)
                .multilineTextAlignment(.leading)
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.sunken, in: .rect(cornerRadius: 10, style: .continuous))
        .padding(.top, 2)
    }
}

struct TightLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) { configuration.icon; configuration.title }
    }
}
