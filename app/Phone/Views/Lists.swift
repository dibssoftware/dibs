import SwiftUI

// MARK: Inbox (3.2)

// Only what the person has to press a button on, and nobody else will: questions (one an agent is
// stopped on first), urgent alerts, work nobody took. One list on one surface, no section heads.
// Its length is the only red number in the app.
struct InboxView: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav
    // On an iPad the rows pick what the column beside them shows, instead of pushing it.
    var split = false

    var body: some View {
        let n = store.needs
        List {
            Section {
                VStack(alignment: .leading, spacing: 10) {
                    if store.loaded { Headline(count: n.count) }
                    StatusBanners()
                    if let c = store.catchUp { CatchUpBanner(summary: c) }
                    if !n.questions.isEmpty, let line = store.talkLine {
                        DoOnMac(text: line, command: store.level.limitCommand)
                    }
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 6, trailing: 4))
                .listRowSeparator(.hidden)
            }
            if !n.isEmpty {
                Section {
                    ForEach(n.rows) { row in
                        InboxRow(row: row, split: split)
                            .listRowBackground(split && nav.inboxPick == row.id ? Palette.sunken : Palette.surface)
                            .listRowInsets(EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14))
                    }
                }
            } else if store.loaded {
                Section { Calm().listRowBackground(Color.clear).listRowSeparator(.hidden) }
            }
            if !store.loaded && store.connectionLine == nil {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 60).listRowBackground(Color.clear)
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(10)
        .barRoom()
        .scrollContentBackground(.hidden)
        .backdrop()
        .refreshable { await store.refreshNow() }
        .navigationTitle("Inbox")
        // The headline is the title, as on the page; the bar keeps the tab's name small.
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { Mark() }
                .sharedBackgroundVisibility(.hidden)
        }
        .onChange(of: nav.pressed) { _, p in
            guard split, nav.tab == .inbox, let p else { return }
            if p.key == .down || p.key == .up {
                nav.inboxPick = Layout.move(nav.inboxPick, by: p.key == .down ? 1 : -1, in: n.rows.map(\.id))
            }
        }
    }
}

// "2 need you" in red, or "Nothing needs you" in ink.
private struct Headline: View {
    let count: Int

    var body: some View {
        Text(count == 0 ? "Nothing needs you" : "\(count) need\(count == 1 ? "s" : "") you")
            .font(Typeface.largeTitle).tracking(-1)
            .foregroundStyle(count == 0 ? Palette.ink : Palette.accent)
            .accessibilityAddTraits(.isHeader)
            .padding(.top, 4)
    }
}

// Nothing needs the person: one line on what goes here, and when it was last looked at.
private struct Calm: View {
    @Environment(PhoneStore.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("When an agent needs an answer, it shows up here.")
                .font(Typeface.body).foregroundStyle(Palette.ink2)
                .fixedSize(horizontal: false, vertical: true)
            if let at = store.updated {
                Text("Updated \(at.formatted(date: .omitted, time: .shortened))")
                    .font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

// The page's mark, top right (.mark in web/app.css): the ticket on its ink.
private struct Mark: View {
    var body: some View {
        Image("LaunchIcon").resizable().scaledToFit()
            .frame(width: 32, height: 32)
            .background(Color(uiColor: Palette.rgb(0x1E1C1A)))
            .clipShape(.rect(cornerRadius: 9, style: .continuous))
            .shadow(color: .black.opacity(0.12), radius: 4, y: 2)
            .accessibilityHidden(true)
    }
}

// While you were away (Things' dismissible banner): one line per agent, by what it's for. Each
// opens that agent; OK puts it away until the next time away. Never counted.
private struct CatchUpBanner: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav
    let summary: CatchUp.Summary

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text("While you were away").font(Typeface.headline).foregroundStyle(Palette.ink)
                Spacer()
                Text(Span.ago(Date.now.timeIntervalSince(summary.since)).replacingOccurrences(of: " ago", with: ""))
                    .font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
            ForEach(summary.lines, id: \.self) { line in
                Button { open(line.to) } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Image(systemName: icon(line.kind)).font(Typeface.footnote.weight(.bold))
                            .foregroundStyle(tint(line.kind)).frame(width: 14).accessibilityHidden(true)
                        Text(line.text).font(Typeface.callout).foregroundStyle(Palette.ink)
                            .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
            HStack {
                Spacer()
                Button("OK") { withAnimation(.snappy) { store.caughtUp() } }
                    .font(Typeface.callout.weight(.semibold))
                    .buttonStyle(.plain)
                    .foregroundStyle(Palette.ink)
                    .frame(minWidth: 44, minHeight: 32)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
        .accessibilityElement(children: .contain)
    }

    private func icon(_ k: CatchUp.Line.Kind) -> String {
        switch k {
        case .ok: "checkmark"
        case .failed: "xmark"
        case .decided: "arrow.up.right"
        }
    }

    private func tint(_ k: CatchUp.Line.Kind) -> Color {
        switch k {
        case .ok: Palette.working
        case .failed: Palette.accent
        case .decided: Palette.ink2
        }
    }

    private func open(_ to: String) {
        nav.tab = .agents
        nav.agentsPath = [.thread(to)]
        nav.agentPick = to
    }
}

// The connection, when there's something to say about it. The hold on new jobs lives on the Mac tab.
struct StatusBanners: View {
    @Environment(PhoneStore.self) private var store

    var body: some View {
        if let line = store.connectionLine {
            VStack(alignment: .leading, spacing: 8) {
                Banner(kind: .trouble, text: line.text, detail: line.detail, retry: line.retry ? { await store.refreshNow() } : nil)
                if let c = line.command { DoOnMac(command: c) }
            }
        }
    }
}

// Anything only the Mac can do: a line saying so, and the command to copy. Never a command in a sentence.
struct DoOnMac: View {
    var text: String? = nil
    let command: String?
    @State private var copied = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let text { Text(text).font(Typeface.footnote).foregroundStyle(Palette.ink2).fixedSize(horizontal: false, vertical: true) }
            if let command {
                HStack(spacing: 10) {
                    Text("Do this on the Mac").font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
                    Spacer(minLength: 8)
                    Button(copied > 0 ? "Copied" : "Copy") {
                        UIPasteboard.general.string = command
                        copied += 1
                    }
                    .font(Typeface.footnote.weight(.semibold))
                    .buttonStyle(.plain)
                    .foregroundStyle(Palette.ink)
                    .accessibilityLabel("Copy the command for the Mac")
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(Palette.sunken, in: .rect(cornerRadius: 10, style: .continuous))
                .sensoryFeedback(.success, trigger: copied)
            }
        }
        .padding(.horizontal, 4)
    }
}

// The square an agent's row and question lead with: the first letter of what it's for.
struct Tile: View {
    let text: String
    var size: CGFloat = 30
    var tint: Color = Palette.ink2

    var body: some View {
        Text(String(text.first.map { $0.uppercased() } ?? "?"))
            .font(.custom(Typeface.family, size: size * 0.48, relativeTo: .footnote).weight(.semibold))
            .foregroundStyle(tint)
            .frame(width: size, height: size)
            .background(Palette.sunken, in: .rect(cornerRadius: size * 0.3, style: .continuous))
            .accessibilityHidden(true)
    }
}

// One Inbox row. A question: who asks by what it's for, the question, and at most two answers on
// the row (the recommended one filled), "More answers" past that. An alert: what's wrong and its
// fix. A handoff: the work, with Give to agent and Drop it.
struct InboxRow: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav
    let row: Inbox.Row
    let split: Bool

    var body: some View {
        switch row {
        case .question(let q): QuestionRow(q: q, open: { open(.question(q.id)) })
        case .ask(let a): AskRow(ask: a, open: { open(.thread(a.to)) })
        case .pending(let p): PendingRow(item: p, open: { open(.thread(p.who)) })
        case .alert(let a): AlertRow(alert: a)
                .swipeActions(edge: .trailing) { if store.level.canAct { Button("Dismiss") { Task { await dismiss(a) } } } }
        case .handoff(let h): HandoffRow(h: h)
                .swipeActions(edge: .trailing) { Button("Hide") { store.hide(h) }.tint(Palette.ink2) }
        }
    }

    private func open(_ r: Route) {
        if split { nav.inboxPick = row.id } else { nav.inboxPath.append(r) }
    }

    private func dismiss(_ a: DibsAlert) async {
        _ = await store.post("/api/alerts/dismiss", [("id", .string(a.id))])
    }
}

private struct QuestionRow: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav
    let q: Question
    let open: () -> Void
    @State private var sending: String?
    @State private var done = 0
    @State private var failed = 0

    private var who: String { store.known(q.agent ?? q.who) }

    var body: some View {
        let (shown, more) = Inbox.inline(q)
        HStack(alignment: .top, spacing: 12) {
            Tile(text: who)
            VStack(alignment: .leading, spacing: 6) {
                Button(action: open) {
                    VStack(alignment: .leading, spacing: 5) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(who).font(Typeface.callout.weight(.semibold)).foregroundStyle(Palette.ink).lineLimit(1)
                            Spacer(minLength: 8)
                            Text(Span.ago(Date.now.timeIntervalSince(q.askedDate)).replacingOccurrences(of: " ago", with: ""))
                                .font(Typeface.footnote).foregroundStyle(Palette.ink3)
                        }
                        if q.waiting {
                            Text("Stopped until you answer").font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.accent)
                        }
                        AskedText(text: q.text, context: 3)
                        if let needs = q.needsYou, !needs.isEmpty {
                            (Text("Only you can: ").fontWeight(.semibold) + Text(needs))
                                .font(Typeface.callout).foregroundStyle(Palette.ink)
                                .multilineTextAlignment(.leading)
                        }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Opens the full question")
                if store.canTalk && !shown.isEmpty {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) { buttons(shown) }
                        VStack(alignment: .leading, spacing: 8) { buttons(shown) }
                    }
                    .padding(.top, 4)
                    if more {
                        Button("More answers", action: open)
                            .font(Typeface.callout.weight(.semibold)).buttonStyle(.plain).foregroundStyle(Palette.ink2)
                            .frame(minHeight: 32)
                    }
                } else if store.canTalk {
                    Button("Write an answer", action: open)
                        .font(Typeface.callout.weight(.semibold)).buttonStyle(.plain).foregroundStyle(Palette.ink)
                        .frame(minHeight: 32)
                }
            }
        }
        .sensoryFeedback(.success, trigger: done)
        .sensoryFeedback(.error, trigger: failed)
        // ⌘Return on the picked question: its recommended answer (Face ID still asks).
        .onChange(of: nav.pressed) { _, p in
            guard p?.key == .send, nav.tab == .inbox, nav.inboxPick == "q-\(q.id)", let first = shown.first, sending == nil else { return }
            Task { await answer(first) }
        }
    }

    @ViewBuilder private func buttons(_ shown: [String]) -> some View {
        ForEach(Array(shown.enumerated()), id: \.element) { i, o in
            Button { Task { await answer(o) } } label: {
                HStack(spacing: 6) {
                    Text(o).lineLimit(2).multilineTextAlignment(.leading)
                    if sending == o { ProgressView().controlSize(.small) }
                }
            }
            .buttonStyle(i == 0 ? DibsButton(primary: true) : DibsButton())
            .disabled(sending != nil)
            .accessibilityLabel(o == q.recommend ? "\(o), recommended" : o)
        }
    }

    private func answer(_ o: String) async {
        sending = o
        let ok = await store.answer(q, o)
        sending = nil
        if ok { done += 1 } else { failed += 1 }
    }
}

// A poll the person hasn't voted on (vote right here, Face ID), or a note an agent marked as
// needing them, with Clear once they've dealt with it.
private struct PendingRow: View {
    @Environment(PhoneStore.self) private var store
    let item: PendingItem
    let open: () -> Void
    @State private var clearing = false

    // A yes or no question in the note, answered from the row.
    private var asks: Bool { store.canTalk && item.poll == nil && (Timeline.yesNo(item.text) || item.body.map(Timeline.yesNo) == true) }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Tile(text: store.known(item.who))
            VStack(alignment: .leading, spacing: 6) {
                Button(action: open) {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(store.known(item.who)).font(Typeface.callout.weight(.semibold)).foregroundStyle(Palette.ink).lineLimit(1)
                            Spacer(minLength: 8)
                            Text(Span.ago(Date.now.timeIntervalSince(Date(ms: item.at))).replacingOccurrences(of: " ago", with: ""))
                                .font(Typeface.footnote).foregroundStyle(Palette.ink3)
                        }
                        if item.poll == nil {
                            // Yes and No below answer the text's last sentence: that sentence shows whole.
                            if asks && Timeline.yesNo(item.text) {
                                AskedText(text: item.text, context: 3)
                            } else {
                                Text(item.text).font(Typeface.body).foregroundStyle(Palette.ink).lineLimit(4).multilineTextAlignment(.leading)
                            }
                            if let b = item.body {
                                if asks && !Timeline.yesNo(item.text) {
                                    AskedText(text: b, context: 2, quiet: true)
                                } else {
                                    Text(b).font(Typeface.callout).foregroundStyle(Palette.ink2).lineLimit(3).multilineTextAlignment(.leading)
                                }
                            }
                        }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Opens the agent")
                if let poll = item.poll {
                    PollCard(poll: poll, asker: item.who, fallbackQuestion: item.text)
                } else if asks {
                    // A yes or no question in a note: answered here in one tap, which clears it.
                    HStack(spacing: 8) {
                        ForEach(["Yes", "No"], id: \.self) { r in
                            Button(r) {
                                store.send(item.who, r)
                                Task {
                                    clearing = true
                                    _ = await store.clear(item)
                                    clearing = false
                                }
                            }
                            .buttonStyle(r == "Yes" ? DibsButton(primary: true) : DibsButton())
                            .disabled(clearing)
                        }
                    }
                } else if store.canTalk {
                    Button(clearing ? "Clearing" : "Clear") {
                        Task {
                            clearing = true
                            _ = await store.clear(item)
                            clearing = false
                        }
                    }
                    .buttonStyle(.dibs)
                    .disabled(clearing)
                }
            }
        }
    }
}

// A question from a Claude desktop session's wrap-up: dibs can't answer it, so it reads only and
// says where to answer. Tapping it opens the agent.
private struct AskRow: View {
    @Environment(PhoneStore.self) private var store
    let ask: Inbox.Ask
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(alignment: .top, spacing: 12) {
                Tile(text: store.known(ask.to))
                VStack(alignment: .leading, spacing: 5) {
                    Text(store.known(ask.to)).font(Typeface.callout.weight(.semibold)).foregroundStyle(Palette.ink).lineLimit(1)
                    Text(ask.text).font(Typeface.body).foregroundStyle(Palette.ink).lineLimit(4).multilineTextAlignment(.leading)
                    if !ask.options.isEmpty {
                        Text(ask.options.joined(separator: "  /  ")).font(Typeface.callout).foregroundStyle(Palette.ink2)
                    }
                    Text(ask.hears ? "Tap to answer." : "Answer this in Claude on the Mac.").font(Typeface.footnote).foregroundStyle(Palette.ink3)
                }
                Spacer(minLength: 0)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens the agent")
    }
}

private struct AlertRow: View {
    @Environment(PhoneStore.self) private var store
    let alert: DibsAlert
    @State private var job: PageBoard.Job?
    @State private var dismissing = false

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "exclamationmark")
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(Palette.accent)
                .frame(width: 30, height: 30)
                .background(Palette.accentWash, in: .rect(cornerRadius: 9, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline) {
                    Text(alert.title).font(Typeface.body).foregroundStyle(Palette.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    Text(Span.ago(Date.now.timeIntervalSince(alert.sinceDate)).replacingOccurrences(of: " ago", with: ""))
                        .font(Typeface.footnote).foregroundStyle(Palette.ink3)
                }
                if let why = alert.why ?? alert.detail {
                    Text(why).font(Typeface.callout).foregroundStyle(Palette.ink2).fixedSize(horizontal: false, vertical: true)
                }
                Text(alert.fix).font(Typeface.callout).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    if store.level.canAct, AlertFix.action(alert.run) != nil {
                        AlertFixButton(alert: alert)
                    } else if let j = alert.job.flatMap({ id in store.board?.jobs.first { $0.id == id } }) {
                        Button("Open the job") { job = j }.buttonStyle(.dibs)
                    }
                    if store.level.canAct {
                        Button(dismissing ? "Dismissing" : "Dismiss") {
                            Task {
                                dismissing = true
                                _ = await store.post("/api/alerts/dismiss", [("id", .string(alert.id))])
                                dismissing = false
                            }
                        }
                        .buttonStyle(.dibs)
                        .disabled(dismissing)
                    }
                }
                .padding(.top, 2)
            }
        }
        .sheet(item: $job) { j in JobSheet(id: j.id) }
        .accessibilityElement(children: .contain)
    }
}

// Work an agent handed over that no agent has taken.
private struct HandoffRow: View {
    @Environment(PhoneStore.self) private var store
    let h: PageBoard.Handoff
    @State private var giving = false
    @State private var dropping = false
    @State private var more = false

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "arrow.right.arrow.left")
                .font(.system(size: 12, weight: .bold))
                .foregroundStyle(Palette.yellowInk)
                .frame(width: 30, height: 30)
                .background(Palette.yellowWash, in: .rect(cornerRadius: 9, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline) {
                    Text(h.title).font(Typeface.body).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    if let at = h.at {
                        Text(Span.ago(Date.now.timeIntervalSince(Date(ms: at))).replacingOccurrences(of: " ago", with: ""))
                            .font(Typeface.footnote).foregroundStyle(Palette.ink3)
                    }
                }
                if let c = h.context, !c.isEmpty {
                    Text(c).font(Typeface.callout).foregroundStyle(Palette.ink2)
                        .lineLimit(more ? nil : 3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Text(h.to.map { "\(store.known($0)) hasn't taken this." } ?? "No agent has taken this.")
                    .font(Typeface.footnote).foregroundStyle(Palette.ink3)
                HStack(spacing: 8) {
                    if store.canTalk { Button("Give to agent") { giving = true }.buttonStyle(.dibsPrimary) }
                    if store.level.canAct {
                        Button(dropping ? "Dropping" : "Drop it") {
                            Task {
                                dropping = true
                                _ = await store.drop(h)
                                dropping = false
                            }
                        }
                        .buttonStyle(.dibs)
                        .disabled(dropping)
                    }
                }
                .padding(.top, 2)
            }
        }
        .sheet(isPresented: $giving) { GiveSheet(handoff: h) }
        .accessibilityElement(children: .contain)
    }
}

// Who should take it: each live agent by what it's for.
private struct GiveSheet: View {
    @Environment(PhoneStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let handoff: PageBoard.Handoff
    @State private var sending: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text(handoff.title).font(Typeface.headline).foregroundStyle(Palette.ink)
                        .listRowBackground(Color.clear)
                }
                Section {
                    ForEach(store.agents.now.filter { $0.state != .ended }) { a in
                        Button { Task { await give(a.to) } } label: {
                            HStack(spacing: 12) {
                                Tile(text: a.forText, size: 28)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(a.forText).font(Typeface.body).foregroundStyle(Palette.ink).lineLimit(1)
                                    Text(a.state.word).font(Typeface.footnote).foregroundStyle(Palette.ink3)
                                }
                                Spacer()
                                if sending == a.to { ProgressView() }
                            }
                        }
                        .disabled(sending != nil)
                    }
                } footer: {
                    Text("It gets a message asking it to take this.").font(Typeface.footnote)
                }
            }
            .scrollContentBackground(.hidden)
            .backdrop()
            .navigationTitle("Give to agent")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }

    private func give(_ to: String) async {
        sending = to
        let ok = await store.give(handoff, to: to)
        sending = nil
        if ok { dismiss() }
    }
}

// MARK: Agents (3.3)

// One row per session, its work in plain words; each opens its conversation. Needs you first,
// then the one that moved last; ended sessions fold under Earlier. Last, what agents said to
// each other.
struct AgentsView: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav
    var split = false
    @State private var search = ""
    @State private var earlierOpen = false

    var body: some View {
        @Bindable var nav = nav
        let all = store.agents
        let now = all.now.filter { Picture.matches($0, search: search) }
        let earlier = all.earlier.filter { Picture.matches($0, search: search) }
        List {
            if store.connectionLine != nil {
                Section { StatusBanners().listRowBackground(Color.clear).listRowInsets(EdgeInsets()) }
            }
            if !now.isEmpty {
                Section { ForEach(now) { a in row(a) } }
            }
            if !earlier.isEmpty {
                Section {
                    Button { withAnimation(.snappy) { earlierOpen.toggle() } } label: {
                        HStack {
                            Text("Earlier").font(Typeface.callout.weight(.semibold)).foregroundStyle(Palette.ink2)
                            Text("\(earlier.count)").font(Typeface.callout.monospacedDigit()).foregroundStyle(Palette.ink3)
                            Spacer()
                            Image(systemName: "chevron.right").font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink3)
                                .rotationEffect(.degrees(earlierOpen || !search.isEmpty ? 90 : 0))
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .listRowBackground(Palette.surface)
                    if earlierOpen || !search.isEmpty { ForEach(earlier) { a in row(a) } }
                }
            }
            if let line = BetweenView.newest(store.threads?.between ?? [], known: store.known) {
                Section {
                    link(.between, id: "between") {
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: "arrow.left.arrow.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(Palette.ink2)
                                .frame(width: 30, height: 30).background(Palette.sunken, in: .rect(cornerRadius: 9, style: .continuous))
                            VStack(alignment: .leading, spacing: 3) {
                                HStack {
                                    Text("Between agents").font(Typeface.headline).foregroundStyle(Palette.ink)
                                    Spacer()
                                    Text("\(store.threads?.between.count ?? 0)").font(Typeface.footnote.monospacedDigit()).foregroundStyle(Palette.ink3)
                                }
                                Text(line).font(Typeface.callout).foregroundStyle(Palette.ink2).lineLimit(1)
                            }
                        }
                    }
                }
            }
            if now.isEmpty && earlier.isEmpty && store.loaded {
                Text(search.isEmpty ? "No agent has written to you yet." : "No agent matches \"\(search)\".")
                    .font(Typeface.body).foregroundStyle(Palette.ink2)
                    .listRowBackground(Color.clear)
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(14)
        .barRoom()
        .scrollContentBackground(.hidden)
        .backdrop()
        .refreshable { await store.refreshNow() }
        .navigationTitle("Agents")
        .searchable(text: $search, isPresented: $nav.searching, placement: .navigationBarDrawer(displayMode: .automatic), prompt: "Agents and what they're on")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { nav.composing = true } label: { Image(systemName: "square.and.pencil") }
                    .accessibilityLabel("New message")
                    .disabled(!store.canTalk)
            }
        }
        .onChange(of: nav.pressed) { _, p in
            guard split, nav.tab == .agents, let p else { return }
            if p.key == .down || p.key == .up {
                nav.agentPick = Layout.move(nav.agentPick, by: p.key == .down ? 1 : -1, in: now.map(\.to))
            }
        }
    }

    private func row(_ a: Picture.Agent) -> some View {
        link(.thread(a.to), id: a.to) { AgentRow(agent: a) }
            .contextMenu {
                if a.unread > 0 { Button("Mark as read", systemImage: "checkmark") { store.opened(a.to) } }
                Button("Copy name", systemImage: "doc.on.doc") { UIPasteboard.general.string = a.to }
            }
    }

    // A row that pushes on a phone and picks on an iPad.
    @ViewBuilder private func link<L: View>(_ r: Route, id: String, @ViewBuilder label: () -> L) -> some View {
        if split {
            Button {
                if case .thread(let to) = r { nav.agentPick = to } else { nav.agentsPath = [r] }
            } label: { label().contentShape(.rect) }
            .buttonStyle(.plain)
            .listRowBackground(nav.agentPick == id ? Palette.sunken : Palette.surface)
        } else {
            NavigationLink(value: r) { label() }
                .listRowBackground(Palette.surface)
        }
    }
}

// Three lines at most: what it's for (bold while unread), then Needs you, Blocked or Now with its
// plan, then its newest result. The dot: filled green working, a green ring ready, gray idle.
struct AgentRow: View {
    @Environment(\.dynamicTypeSize) private var size
    let agent: Picture.Agent

    var body: some View {
        let two = Picture.line2(agent), three = Picture.line3(agent)
        HStack(alignment: .top, spacing: 12) {
            Dot(state: agent.state).padding(.top, 7)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(agent.forText)
                        .font(agent.unread > 0 ? Typeface.headline : Typeface.headline.weight(.medium))
                        .foregroundStyle(agent.state == .ended ? Palette.ink2 : Palette.ink)
                        // What it's for is the row's most important line: it gets two before it's cut.
                        .lineLimit(size.isAccessibilitySize ? 4 : 2)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Text(Span.ago(Date.now.timeIntervalSince(Date(ms: agent.last))).replacingOccurrences(of: " ago", with: "").replacingOccurrences(of: "just now", with: "now"))
                        .font(Typeface.footnote).foregroundStyle(Palette.ink3).fixedSize()
                    if agent.unread > 0 { Unread(count: agent.unread) }
                }
                if let two { LineText(line: two) }
                if let three { LineText(line: three) }
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([agent.forText, agent.state.word, two?.full, three?.full, agent.unread > 0 ? "\(agent.unread) unread" : nil]
            .compactMap { $0 }.joined(separator: ". "))
        .accessibilityHint("Opens the conversation")
    }
}

// A row's second or third line in its tone: red for what needs the person, yellow ink for what
// blocks the agent, a check or a cross for a result, gray when there's nothing new.
struct LineText: View {
    @Environment(\.dynamicTypeSize) private var size
    let line: Picture.Line

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            if line.tone == .ok || line.tone == .failed {
                Image(systemName: line.tone == .ok ? "checkmark" : "xmark")
                    .font(Typeface.label.weight(.bold))
                    .foregroundStyle(line.tone == .ok ? Palette.working : Palette.accent)
                    .accessibilityHidden(true)
            }
            Text(line.text)
                .font(Typeface.callout)
                .foregroundStyle(color)
                .lineLimit(size.isAccessibilitySize ? 3 : 1)
            // The plan's count and the helpers stay whole when the words before them are cut.
            if let trail = line.trail {
                Text("· \(trail)").font(Typeface.callout).foregroundStyle(Palette.ink3).lineLimit(1).fixedSize()
            }
        }
    }

    private var color: Color {
        switch line.tone {
        case .needs: Palette.accent
        case .blocked: Palette.yellowInk
        case .plain, .ok, .failed: Palette.ink2
        case .quiet: Palette.ink3
        }
    }
}

struct Dot: View {
    let state: Picture.State

    var body: some View {
        Group {
            switch state {
            case .working: Circle().fill(Palette.working)
            case .ready: Circle().strokeBorder(Palette.working, lineWidth: 2)
            case .idle: Circle().fill(Palette.ink3.opacity(0.5))
            case .ended: Circle().fill(.clear)
            }
        }
        .frame(width: 10, height: 10)
        .accessibilityHidden(true)
    }
}

// Unread messages, in ink: the Inbox's count is the only red number in the app.
struct Unread: View {
    let count: Int

    var body: some View {
        Text("\(count)")
            .font(Typeface.footnote.weight(.bold).monospacedDigit())
            .foregroundStyle(Palette.onInk)
            .padding(.horizontal, 7)
            .padding(.vertical, 1)
            .background(Palette.ink, in: Capsule())
    }
}

struct TightLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) { configuration.icon; configuration.title }
    }
}

// Words first, then the icon: "Show all of it" with its chevron after.
struct TrailingIcon: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) { configuration.title; configuration.icon.imageScale(.small) }
    }
}

// The bar above the tabs floats over the screen: while it shows, a list keeps that much room at
// its foot, so its last row and its buttons can always be scrolled clear of it.
private struct BarRoom: ViewModifier {
    @Environment(PhoneStore.self) private var store
    @Environment(\.horizontalSizeClass) private var width
    // The tab accessory's height, and a little air.
    static let height: CGFloat = 72

    func body(content: Content) -> some View {
        let shown = width != .regular && Picture.lead(store.agents.now) != nil
        content.contentMargins(.bottom, shown ? Self.height : 0, for: .scrollContent)
    }
}

extension View {
    func barRoom() -> some View { modifier(BarRoom()) }
}

// An alert's fix as one tap, when it's something the phone can do to a job still on the board:
// "Let it go first", "Stop it" (which asks first). Nothing when the fix isn't a job action.
struct AlertFixButton: View {
    @Environment(PhoneStore.self) private var store
    let alert: DibsAlert
    @State private var acting = false
    @State private var stopping = false
    @State private var done = 0

    private var fix: (action: Jobs.Action, job: PageBoard.Job)? {
        guard let f = AlertFix.action(alert.run), let j = store.board?.jobs.first(where: { $0.id == f.job }) else { return nil }
        return (f.action, j)
    }

    var body: some View {
        if store.level.canAct, let f = fix {
            Button {
                if f.action == .stop { stopping = true } else { Task { await perform(f.action, f.job) } }
            } label: {
                HStack(spacing: 6) {
                    Text(AlertFix.title(f.action))
                    if acting { ProgressView().controlSize(.small) }
                }
                // One line: "Let it go first" broke after "Let it" beside Open the job and Dismiss.
                .fixedSize()
            }
            .buttonStyle(.dibsPrimary)
            .disabled(acting)
            .sensoryFeedback(.success, trigger: done)
            .confirmationDialog(Jobs.stopTitle(f.job), isPresented: $stopping, titleVisibility: .visible) {
                Button(Jobs.stopButton(f.job), role: .destructive) { Task { await perform(.stop, f.job) } }
            } message: {
                Text(Jobs.stopWarning(f.job))
            }
        }
    }

    private func perform(_ a: Jobs.Action, _ j: PageBoard.Job) async {
        acting = true
        if await store.act(a, on: j) { done += 1 }
        acting = false
    }
}

// A text whose last sentence is the question its row's buttons answer: what comes before it cut to
// `context` lines, the question itself never cut (w2: Yes and No showed under a text cut off before
// its question).
struct AskedText: View {
    let text: String
    var context = 3
    // A note's body under its summary: smaller and quieter.
    var quiet = false

    var body: some View {
        let parts = Ask.split(text)
        VStack(alignment: .leading, spacing: 4) {
            if !parts.context.isEmpty {
                Text(parts.context)
                    .font(quiet ? Typeface.callout : Typeface.body).foregroundStyle(Palette.ink2)
                    .lineLimit(context).multilineTextAlignment(.leading)
            }
            Text(parts.ask)
                .font((quiet ? Typeface.callout : Typeface.body).weight(.semibold)).foregroundStyle(Palette.ink)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
