import SwiftUI

// Everything about one agent, in the order the person reads it (3.5): what it's for, what it
// needs or what blocks it or what it's doing, its plan, what it finished, the decisions it made
// without them, the files it sent, its helpers, what it was asked, and the details folded away.
// A sheet over the conversation on a phone; a column beside it on a wide iPad.
struct AgentSheet: View {
    @Environment(PhoneStore.self) private var store
    let to: String
    let decisions: [OpenDecision]
    var inline = false
    @State private var details = false
    @State private var fullAsk = false

    private var thread: AgentThread? { store.thread(to) }
    private var agent: Picture.Agent? { store.picture(to) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if let agent { content(agent) }
            }
            .padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .backdrop()
        .navigationTitle(inline ? "" : "About")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder private func content(_ a: Picture.Agent) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(a.forText).font(Typeface.title.weight(.semibold)).foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text(a.parent.map { "Helper of \(store.known($0))" } ?? a.state.word).font(Typeface.footnote).foregroundStyle(Palette.ink3)
        }
        if let n = a.needs {
            fact("Needs you", n, color: Palette.accent)
        } else if let b = a.blocked {
            fact("Blocked", b, color: Palette.yellowInk)
        } else if let n = a.now {
            fact("Now", n)
        } else if let q = a.quietFor {
            fact("Now", "No update for \(Span.of(q))", color: Palette.ink3)
        }
        if let p = a.plan {
            section("Plan", trailing: Picture.progress(p)) { PlanList(plan: p) }
        }
        if !a.results.isEmpty {
            section("Results") {
                ForEach(Array(a.results.enumerated()), id: \.offset) { _, r in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Image(systemName: r.ok == false ? "xmark" : "checkmark").font(Typeface.footnote.weight(.bold))
                            .foregroundStyle(r.ok == false ? Palette.accent : Palette.working)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(r.text).font(Typeface.callout).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
                            Text(Span.ago(Date.now.timeIntervalSince(Date(ms: r.at)))).font(Typeface.footnote).foregroundStyle(Palette.ink3)
                        }
                    }
                }
            }
        }
        if !allDecisions.isEmpty {
            section("Decisions") {
                ForEach(allDecisions, id: \.id) { d in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(d.text).font(Typeface.callout).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
                        Text([d.chose.map { "Went with \($0)" }, open.contains(d.id) ? "open" : "looked at"].compactMap { $0 }.joined(separator: " · "))
                            .font(Typeface.footnote).foregroundStyle(Palette.ink3)
                    }
                }
            }
        }
        let files = (store.conversation(to)).flatMap(\.attachments)
        if !files.isEmpty {
            section("Files", trailing: "\(files.count)") {
                ForEach(files) { f in AttachmentCard(attachment: f) }
            }
        }
        let helpers = store.helpers(of: to)
        if !helpers.isEmpty {
            section("Helpers", trailing: "\(helpers.count)") {
                ForEach(helpers) { h in
                    NavigationLink(value: Route.thread(h.to)) {
                        if let p = store.picture(h.to) { AgentRow(agent: p) }
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        if let asked = a.asked {
            section("Asked to") {
                Text(asked).font(Typeface.callout).foregroundStyle(Palette.ink2)
                    .lineLimit(fullAsk ? nil : 4)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                if asked.count > 200 {
                    Button(fullAsk ? "Less" : "More") { withAnimation(.snappy) { fullAsk.toggle() } }
                        .font(Typeface.footnote.weight(.semibold)).buttonStyle(.plain).foregroundStyle(Palette.ink2)
                }
            }
        }
        DisclosureGroup(isExpanded: $details) {
            VStack(alignment: .leading, spacing: 8) {
                if let f = a.folder { row("Folder", f) }
                if let b = a.branch { row("Branch", b) }
                if let m = a.model { row("Model", m) }
                if let s = thread?.about?.started, thread?.alive == true { row("Up for", AgentAbout.span(Date.now.timeIntervalSince(Date(ms: s)))) }
                if let l = a.lastStep { row("Last step", l) }
                row("Name", to)
                if let thread { AgentJobs(thread: thread) }
            }
            .padding(.top, 8)
        } label: {
            Text("Details").font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
        }
        .tint(Palette.ink2)
    }

    private var open: Set<String> { Set(decisions.map(\.id)) }

    // Open ones first, then those the person looked at, from the conversation.
    private var allDecisions: [OpenDecision] {
        let cleared = store.thread(to).map { t in
            Inbox.decisions([t], questions: store.questions?.questions ?? [], seen: [:]).filter { !$0.pending }
                .map { OpenDecision(id: $0.id, text: $0.text, chose: $0.chose, why: $0.why, at: $0.at, cleared: true) }
        } ?? []
        return decisions + cleared.filter { !open.contains($0.id) }
    }

    private func fact(_ label: String, _ text: String, color: Color = Palette.ink) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink3)
            Text(text).font(Typeface.body).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    private func section<C: View>(_ title: String, trailing: String? = nil, @ViewBuilder content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2).accessibilityAddTraits(.isHeader)
                Spacer()
                if let trailing { Text(trailing).font(Typeface.footnote.monospacedDigit()).foregroundStyle(Palette.ink3) }
            }
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func row(_ k: String, _ v: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(k).font(Typeface.footnote).foregroundStyle(Palette.ink3).frame(width: 78, alignment: .leading)
            Text(v).font(Typeface.footnote).foregroundStyle(Palette.ink).textSelection(.enabled)
        }
    }
}

// A session's helpers (its subagents), each in the same three lines as an agent's row.
struct HelpersView: View {
    @Environment(PhoneStore.self) private var store
    let to: String

    var body: some View {
        List {
            ForEach(store.helpers(of: to)) { h in
                if let p = store.picture(h.to) {
                    NavigationLink(value: Route.thread(h.to)) { AgentRow(agent: p) }
                        .listRowBackground(Palette.surface)
                }
            }
        }
        .scrollContentBackground(.hidden)
        .backdrop()
        .navigationTitle("Helpers")
        .navigationBarTitleDisplayMode(.inline)
    }
}

// What agents told each other, read-only, newest last.
struct BetweenView: View {
    @Environment(PhoneStore.self) private var store

    // "web-app to api-server: use the staging database", the Agents list's last row.
    static func newest(_ list: [StreamItem], known: (String) -> String) -> String? {
        guard let s = list.max(by: { $0.at < $1.at }) else { return nil }
        return "\(known(s.from ?? "an agent")) to \(known(s.to ?? "an agent")): \(s.text)"
    }

    var body: some View {
        let list = (store.threads?.between ?? []).sorted { $0.at < $1.at }
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                ForEach(list) { s in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(store.known(s.from ?? "an agent")).fontWeight(.semibold)
                            Image(systemName: "arrow.right").font(Typeface.label).foregroundStyle(Palette.ink3)
                            Text(store.known(s.to ?? "the person")).fontWeight(.semibold)
                            Spacer()
                            Text(Span.ago(Date.now.timeIntervalSince(s.date))).foregroundStyle(Palette.ink3)
                        }
                        .font(Typeface.footnote).foregroundStyle(Palette.ink2)
                        Text(s.text).font(Typeface.callout).foregroundStyle(Palette.ink).textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityElement(children: .combine)
                }
                if list.isEmpty { Text("No messages between agents yet.").foregroundStyle(Palette.ink2) }
            }
            .padding(16)
            .frame(maxWidth: 720, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .defaultScrollAnchor(.bottom)
        .backdrop()
        .navigationTitle("Between agents")
        .navigationBarTitleDisplayMode(.inline)
    }
}

// One finished run: what it meant first, then the command, resources, wait and exit code.
struct RunView: View {
    @Environment(PhoneStore.self) private var store
    let id: Int
    @State private var run: RunDetail?
    @State private var loaded = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if let r = run {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Image(systemName: r.ok == false ? "xmark" : "checkmark").font(Typeface.headline)
                            .foregroundStyle(r.ok == false ? Palette.accent : Palette.working)
                        Text(r.outcome ?? r.purpose ?? "Run \(id)").font(Typeface.question).foregroundStyle(Palette.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    VStack(alignment: .leading, spacing: 12) {
                        if let w = r.who { fact("Agent", store.known(w)) }
                        if let p = r.purpose { fact("For", p) }
                        if let c = r.cmd { fact("Command", c, mono: true) }
                        if !r.res.isEmpty { fact("Used", Jobs.resources(r.res)) }
                        if let w = r.waitedMs { fact("Waited", w < 60_000 ? "\(Int(w / 1000))s" : Span.of(w / 1000)) }
                        if let m = r.ranMs { fact("Ran", m < 60_000 ? "\(Int(m / 1000))s" : Span.of(m / 1000)) }
                        if let code = r.code { fact("Exit code", "\(code)") }
                        if let at = r.at { fact("Ended", Date(ms: at).formatted(date: .abbreviated, time: .shortened)) }
                        fact("Run", "#\(id)")
                    }
                    .padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .card()
                } else if loaded {
                    Text("This run is no longer on the Mac's list.").font(Typeface.headline).foregroundStyle(Palette.ink2)
                } else {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 60)
                }
            }
            .padding(18)
            .frame(maxWidth: 680, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .backdrop()
        .navigationTitle("Run")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            run = await store.run(id)
            loaded = true
        }
    }

    private func fact(_ k: String, _ v: String, mono: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(k).font(Typeface.footnote).foregroundStyle(Palette.ink3)
            Text(v).font(mono ? .system(.callout, design: .monospaced) : Typeface.callout).foregroundStyle(Palette.ink)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

// New message: To "Every agent" or one agent by what it's for, then the words.
struct ComposeSheet: View {
    @Environment(PhoneStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let to: String?
    @State private var pick: String = ""
    @State private var text = ""
    @State private var sending = false
    @FocusState private var focused: Bool

    private static let everyone = "*"

    var body: some View {
        let live = store.agents.now.filter { $0.state != .ended }
        NavigationStack {
            Form {
                Section {
                    Picker("To", selection: $pick) {
                        Text("Every agent").tag(Self.everyone)
                        ForEach(live) { a in Text(a.forText).tag(a.to) }
                    }
                    .font(Typeface.body)
                } footer: {
                    if pick == Self.everyone {
                        Text(live.isEmpty ? "No agent is running right now." : live.count == 1 ? "1 agent gets this." : "\(live.count) agents get this.")
                    } else if let a = live.first(where: { $0.to == pick }), a.state == .idle {
                        Text(Picture.reachLine(.idle))
                    }
                }
                Section {
                    TextField("Message", text: $text, axis: .vertical)
                        .font(Typeface.body)
                        .lineLimit(4 ... 12)
                        .focused($focused)
                }
            }
            .scrollContentBackground(.hidden)
            .backdrop()
            .navigationTitle("New message")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(sending ? "Sending" : "Send") { Task { await send() } }
                        .disabled(sending || words.isEmpty || !store.canTalk)
                        .keyboardShortcut(.return, modifiers: .command)
                }
            }
            .onAppear {
                pick = to.flatMap { t in live.contains { $0.to == t } ? t : nil } ?? Self.everyone
                focused = true
            }
        }
        .presentationDetents([.medium, .large])
    }

    private var words: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func send() async {
        sending = true
        let ok = pick == Self.everyone ? await store.tellAll(words) : await store.tell(pick, words)
        sending = false
        if ok { dismiss() }
    }
}
