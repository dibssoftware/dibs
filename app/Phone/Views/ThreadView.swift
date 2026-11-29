import SwiftUI

// One agent's conversation with the person (3.4): what it's for over the conversation, the one
// strip that says its state (and opens into its plan), its open decisions pinned under that, then
// every row in a look nothing else shares, and a box to write to it.
struct ThreadView: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav
    @Environment(\.wide) private var wide
    @Environment(\.scenePhase) private var phase
    let to: String

    private var thread: AgentThread? { store.thread(to) }
    private var items: [ChatItem] { store.conversation(to) }
    private var picture: Picture.Agent? { store.picture(to) }

    @State private var posts: [ProgressPost] = []
    @State private var about = false
    @State private var decisions: [OpenDecision] = []
    @State private var showDecisions = false
    @State private var draft = ""
    @State private var focus = 0
    @FocusState private var typing: Bool
    @State private var look: Preview?
    // A message to scroll to: the question above the one-tap answers, tapped.
    @State private var jumpTo: String?
    // When each of the agent's bubbles came on screen, for marking it seen after a second.
    @State private var onScreen: [String: Date] = [:]

    private var sheetOpen: Bool { about || showDecisions || look != nil }

    private var entries: [Timeline.Entry] {
        let mine = (store.board?.recent ?? []).filter { r in thread.map { Describe.mine($0, who: r.who, label: nil) } ?? false }
        let runs = Timeline.runs(mine, results: picture?.results ?? [])
        let between = (store.threads?.between ?? []).compactMap { s -> (StreamItem, Bool)? in
            if s.from == to { return (s, true) }
            if s.to == to { return (s, false) }
            return nil
        }
        return Timeline.build(items, posts: posts, runs: runs, between: between)
    }

    // Every picture and PDF in the conversation, for QuickLook to swipe through.
    private var previewable: [Attachment] {
        items.flatMap(\.attachments).filter { [.image, .video, .pdf].contains($0.kind) && !$0.gone && !$0.refused }
    }

    var body: some View {
        conversation
            // Solid and above the conversation, never over it: content starts below the strip.
            // The canvas runs up behind the title bar too: iOS 26's bar is see-through, and messages
            // scrolled up read through the gap between it and the strip (TestFlight, build 11).
            .safeAreaInset(edge: .top, spacing: 0) { bars.frame(maxWidth: .infinity).background(Palette.canvas.ignoresSafeArea(edges: .top)) }
            .backdrop()
            .safeAreaInset(edge: .bottom, spacing: 0) {
                Composer(to: to, reach: thread?.reach ?? .working, text: $draft, focusTick: focus, focused: $typing) { jumpTo = $0 }
            }
            .toolbar(.hidden, for: .tabBar)
            .modifier(Chrome(to: to, picture: picture, about: $about))
            .sheet(isPresented: $about) {
                NavigationStack {
                    AgentSheet(to: to, decisions: decisions)
                        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { about = false } } }
                }
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
            }
            .sheet(isPresented: $showDecisions) {
                DecisionsSheet(decisions: decisions, fine: { d in await fine(d) }) { d in
                    showDecisions = false
                    draft = "Instead of \(d.chose ?? "that"), "
                    focus += 1
                }
            }
            .sheet(item: $look) { l in QuickLook(urls: l.urls, start: l.start).ignoresSafeArea() }
            .inspector(isPresented: Binding(get: { wide && nav.inspector }, set: { nav.inspector = $0 })) {
                AgentSheet(to: to, decisions: decisions, inline: true)
                    .inspectorColumnWidth(min: 300, ideal: 340, max: 420)
            }
            // A sheet over a raised keyboard was half hidden (TestFlight feedback, builds 8 and 11):
            // any sheet this screen opens puts the keyboard away first.
            .onChange(of: sheetOpen) { _, open in if open { typing = false; Keyboard.dismiss() } }
            .environment(\.editUnsent) { words in
                draft = words
                focus += 1
            }
            #if DEBUG
            .task {
                if let words = Demo.typing { draft = words; focus += 1 }
                // DIBS_DEMO_FETCH=<attachment id>: tapped by itself once the screen has settled, so a
                // screenshot can catch the download (with DIBS_DEMO_SLOW=1) and what it opens.
                if let id = ProcessInfo.processInfo.environment["DIBS_DEMO_FETCH"], let item = items.first(where: { $0.attachments.contains { $0.id == id } }),
                   let a = item.attachments.first(where: { $0.id == id }) {
                    try? await Task.sleep(for: .seconds(4))
                    jumpTo = item.id
                    try? await Task.sleep(for: .seconds(1))
                    await open(a)
                }
                if ProcessInfo.processInfo.environment["DIBS_DEMO_SHEET"] == "agent" {
                    try? await Task.sleep(for: .seconds(1.5))
                    about = true
                }
            }
            #endif
            .onAppear { store.opened(to) }
            .onChange(of: thread?.last) { store.opened(to) }
            // Again whenever its task moves on or it says something, so a new post shows without a pull.
            .task(id: "\(thread?.task?.at ?? 0) \(thread?.last ?? 0)") {
                await loadPosts()
                decisions = await store.decisions(to)
            }
            .task(id: onScreen.keys.sorted().joined()) { await markSeen() }
            .onChange(of: nav.pressed) { _, p in
                guard nav.openAgent == to, p?.key == .look, let last = previewable.last else { return }
                Task { await open(last) }
            }
            .environment(\.openAttachment) { a in Task { await open(a) } }
    }

    @ViewBuilder private var bars: some View {
        VStack(spacing: 6) {
            if let picture {
                WorkStrip(agent: picture, jobs: thread.map { Describe.myJobs($0, board: store.board) } ?? [])
                if !decisions.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        if !decisions.isEmpty {
                            Button { showDecisions = true } label: {
                                Pill(text: "\(decisions.count) decision\(decisions.count == 1 ? "" : "s") made without you", icon: "arrow.up.right")
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 12)
                    }
                }
            }
        }
        .padding(.top, 6)
        .padding(.bottom, 4)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private var conversation: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    StatusBanners().padding(.bottom, 10)
                    ForEach(entries) { e in
                        row(e).padding(.top, gap(e))
                    }
                    if items.isEmpty && posts.isEmpty {
                        Text("No messages yet.")
                            .font(Typeface.callout).foregroundStyle(Palette.ink2)
                            .padding(.top, 12)
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .frame(maxWidth: 760)
                .frame(maxWidth: .infinity)
            }
            // Pinned to the newest message, also when the keyboard or a taller field shrinks the view.
            .defaultScrollAnchor(.bottom)
            .defaultScrollAnchor(.bottom, for: .sizeChanges)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: entries.count) { withAnimation(.snappy) { reader.scrollTo("end", anchor: .bottom) } }
            .onChange(of: typing) { _, up in
                if up { withAnimation(.snappy) { reader.scrollTo("end", anchor: .bottom) } }
            }
            .onChange(of: jumpTo) { _, id in
                guard let id else { return }
                withAnimation(.snappy) { reader.scrollTo(id, anchor: .center) }
                jumpTo = nil
            }
        }
        .refreshable { await store.refreshNow(); await loadPosts() }
    }

    @ViewBuilder private func row(_ e: Timeline.Entry) -> some View {
        switch e {
        case .time(let d):
            Text(Timeline.divider(d))
                .font(Typeface.label).tracking(0.2)
                .foregroundStyle(Palette.ink3)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4)
        case .text(let item, let first, let last):
            Bubble(item: item, all: items, first: first, last: last)
                .onAppear { if item.kind != .mine, !item.seen, let id = item.messageId { onScreen[id] = .now } }
                .onDisappear { if let id = item.messageId { onScreen[id] = nil } }
        case .log(let l): WorkLog(log: l)
        case .blocked(let p): BlockedLine(post: p)
        case .run(let r): RunLine(run: r)
        case .decided(let i):
            DecidedCard(item: i, open: decisions.first { $0.id == i.id || $0.id == "q-\(i.question?.id ?? "")" }) { d in await fine(d) } change: { chose in
                draft = "Instead of \(chose ?? "that"), "
                focus += 1
            }
        case .between(let s, let out): BetweenLine(item: s, out: out)
        }
    }

    // Close within a run, apart between runs, as in Messages.
    private func gap(_ e: Timeline.Entry) -> CGFloat {
        switch e {
        case .time: 14
        case .text(_, let first, _): first ? 10 : 2
        default: 8
        }
    }

    private func loadPosts() async {
        guard let thread else { return }
        // One post this app can't read doesn't cost the rest.
        guard let list = await store.read([Lenient<ProgressPost>].self, "/api/posts") else { return }
        posts = Describe.posts(thread, list.compactMap(\.value))
    }

    private func fine(_ d: OpenDecision) async {
        await store.fine(d)
        withAnimation(.snappy) { decisions.removeAll { $0.id == d.id } }
    }

    // A bubble seen for a second with the app in front is seen.
    private func markSeen() async {
        guard !onScreen.isEmpty else { return }
        try? await Task.sleep(for: .seconds(1))
        guard !Task.isCancelled, phase == .active else { return }
        let due = onScreen.filter { Date.now.timeIntervalSince($0.value) >= 1 }.map(\.key)
        store.saw(to, ids: due)
    }

    // QuickLook at this one as soon as it's here, with the conversation's other pictures and PDFs
    // that are already on the phone to swipe to. Build 15 fetched every one of them first, one
    // after another: in a conversation with 19 files a tap waited on 25 MB through the relay.
    private func open(_ a: Attachment) async {
        let url: URL
        do { url = try await store.fetch(a) } catch {
            // Say what really went wrong: a dropped connection isn't a file moved on the Mac.
            store.notice = error.localizedDescription
            return
        }
        let list = [.image, .video, .pdf].contains(a.kind) ? previewable : [a]
        var urls: [URL] = []
        var start = 0
        for item in list {
            if item == a {
                start = urls.count
                urls.append(url)
            } else if let u = store.ready(item) {
                urls.append(u)
            }
        }
        if urls.isEmpty { urls = [url] }
        look = Preview(urls: urls, start: start)
    }
}

struct Preview: Identifiable {
    var urls: [URL]
    var start: Int
    var id: String { urls.map(\.path).joined() + "\(start)" }
}

extension EnvironmentValues {
    // Puts a message that wasn't sent back in the field to change it.
    @Entry var editUnsent: (String) -> Void = { _ in }
    // The iPad is wide enough for the agent's details beside the conversation (Layout.inspectorMin).
    @Entry var wide = false
    // Opens an attachment in QuickLook with the rest of the conversation's pictures.
    @Entry var openAttachment: (Attachment) -> Void = { _ in }
}

private struct Pill: View {
    let text: String
    let icon: String

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: icon).font(Typeface.label.weight(.bold)).foregroundStyle(Palette.ink2)
            Text(text).font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink)
            Image(systemName: "chevron.right").font(Typeface.label).foregroundStyle(Palette.ink3)
        }
        .lineLimit(1)
        .fixedSize()
        .padding(.horizontal, 12).padding(.vertical, 7)
        // Solid, as the title bar is: glass over the conversation read as a blur of whatever passed under.
        .background(Palette.surface, in: Capsule())
        .overlay(Capsule().strokeBorder(Palette.hairline))
    }
}

// The title bar: what the agent is for, its state and name under it; tapping it shows the agent sheet.
private struct Chrome: ViewModifier {
    @Environment(PhoneStore.self) private var store
    let to: String
    let picture: Picture.Agent?
    @Binding var about: Bool

    func body(content: Content) -> some View {
        content
            .navigationTitle(picture?.forText ?? to)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Palette.canvas, for: .navigationBar)
            .toolbarBackgroundVisibility(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Button { about = true } label: {
                        VStack(spacing: 1) {
                            Text(picture?.forText ?? to).font(Typeface.headline).foregroundStyle(Palette.ink).lineLimit(1)
                            (Text(under).foregroundStyle(picture?.state == .working || picture?.state == .ready ? Palette.working : Palette.ink3)
                                + Text(" \(Image(systemName: "chevron.right"))").foregroundStyle(Palette.ink3))
                                .font(Typeface.footnote)
                                .lineLimit(1)
                        }
                        .frame(maxWidth: 280)
                    }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(picture?.forText ?? to), \(under)")
                    .accessibilityHint("Shows its plan, results, files and details")
                    .accessibilityAddTraits([.isHeader, .isButton])
                }
            }
    }

    // "Working · poker · 1 helper"; a helper: "Helper of Poker hand tracker". The sheet it opens lists the helpers.
    private var under: String {
        if let parent = picture?.parent ?? AgentTree.parent(of: to) { return "Helper of \(store.known(parent))" }
        let helpers = picture.map { $0.helpers.count } ?? 0
        return [picture?.state.word, to, helpers > 0 ? "\(helpers) helper\(helpers == 1 ? "" : "s")" : nil].compactMap { $0 }.joined(separator: " · ")
    }
}

// The one place for the agent's state in the conversation: Needs you, Blocked or Now on one line
// with "3 of 5", opening in place into its plan as a checklist.
private struct WorkStrip: View {
    let agent: Picture.Agent
    let jobs: [PageBoard.Job]
    @State private var open = false

    private var line: (text: String, color: Color)? {
        if let n = agent.needs { return ("Needs you: \(Picture.lower(n))", Palette.accent) }
        if let b = agent.blocked { return (b, Palette.yellowInk) }
        if let n = agent.now { return (n, Palette.ink) }
        if let q = agent.quietFor { return ("No update for \(Span.of(q))", Palette.ink3) }
        return nil
    }

    var body: some View {
        if let line {
            Button { if agent.plan != nil { withAnimation(.snappy) { open.toggle() } } } label: {
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 10) {
                        if agent.needs == nil && agent.blocked == nil && agent.now != nil { Pulse(color: Palette.working) }
                        Text(line.text).font(Typeface.callout.weight(.medium)).foregroundStyle(line.color).lineLimit(open ? 3 : 1)
                        Spacer(minLength: 4)
                        if let p = agent.plan {
                            Text(Picture.progress(p)).font(Typeface.footnote.weight(.semibold).monospacedDigit()).foregroundStyle(Palette.ink2)
                            Image(systemName: "chevron.down").font(.caption.weight(.semibold)).foregroundStyle(Palette.ink3)
                                .rotationEffect(.degrees(open ? 180 : 0))
                        }
                    }
                    if open, let p = agent.plan { PlanList(plan: p) }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
                .background(Palette.surface, in: .rect(cornerRadius: 18, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Palette.hairline))
                .shadow(color: .black.opacity(0.05), radius: 6, y: 3)
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 12)
            .accessibilityElement(children: .combine)
            .accessibilityHint(agent.plan == nil ? "" : open ? "Hides the plan" : "Shows the plan")
        }
    }
}

// A plan as a checklist: done items struck through, the current one bold.
struct PlanList: View {
    let plan: AgentWork.Plan

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            ForEach(Array(plan.items.enumerated()), id: \.offset) { _, item in
                HStack(alignment: .firstTextBaseline, spacing: 9) {
                    Image(systemName: item.status == "done" ? "checkmark.circle.fill" : item.status == "doing" ? "circle.inset.filled" : "circle")
                        .font(Typeface.footnote)
                        .foregroundStyle(item.status == "done" ? Palette.working : item.status == "doing" ? Palette.ink : Palette.ink3)
                        .accessibilityHidden(true)
                    Text(item.text)
                        .font(item.status == "doing" ? Typeface.callout.weight(.semibold) : Typeface.callout)
                        .strikethrough(item.status == "done", color: Palette.ink3)
                        .foregroundStyle(item.status == "done" ? Palette.ink3 : Palette.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityLabel("\(item.text), \(item.status == "done" ? "done" : item.status == "doing" ? "now" : "to do")")
                }
            }
        }
    }
}

// A green dot that breathes while the agent works.
private struct Pulse: View {
    let color: Color
    var body: some View {
        Circle().fill(color).frame(width: 8, height: 8)
            .phaseAnimator([false, true]) { dot, on in
                dot.background(Circle().fill(color.opacity(on ? 0 : 0.35)).scaleEffect(on ? 2.6 : 1))
            } animation: { _ in .easeOut(duration: 1.4) }
            .frame(width: 14, height: 14)
            .accessibilityHidden(true)
    }
}

// The agent's steps between its texts, folded into one gray line; a tap lists them.
private struct WorkLog: View {
    let log: Timeline.Log
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(.snappy) { open.toggle() } } label: {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(log.line).font(Typeface.footnote).foregroundStyle(Palette.ink3).lineLimit(open ? nil : 1)
                    if log.steps.count > 1 {
                        Image(systemName: "chevron.right").font(Typeface.label).foregroundStyle(Palette.ink3)
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            if open && log.steps.count > 1 {
                VStack(alignment: .leading, spacing: 5) {
                    ForEach(log.steps, id: \.self) { s in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(Date(ms: s.at).formatted(date: .omitted, time: .shortened)).font(Typeface.label).foregroundStyle(Palette.ink3)
                            Text(s.text).font(Typeface.footnote).foregroundStyle(Palette.ink2).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .padding(.leading, 10)
                .overlay(alignment: .leading) { Rectangle().fill(Palette.hairline).frame(width: 2) }
            }
        }
        .padding(.horizontal, 6)
        .padding(.trailing, 40)
        .accessibilityElement(children: .combine)
    }
}

// A post that says the agent is blocked: never folded, alone, in red.
private struct BlockedLine: View {
    let post: ProgressPost

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "exclamationmark.circle.fill").font(.caption.weight(.semibold)).foregroundStyle(Palette.accent)
            (Text("Blocked: ").fontWeight(.semibold) + Text(post.text))
                .font(Typeface.footnote).foregroundStyle(Palette.accent)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 6)
        .padding(.trailing, 40)
        .accessibilityElement(children: .combine)
    }
}

// A finished run as what it means: "✓ Tests pass, 212 of 212 · 2 min". A tap opens its details.
private struct RunLine: View {
    let run: Timeline.Run

    var body: some View {
        NavigationLink(value: Route.run(run.id)) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: run.ok == false ? "xmark" : "checkmark")
                    .font(Typeface.footnote.weight(.bold))
                    .foregroundStyle(run.ok == false ? Palette.accent : Palette.working)
                (Text(run.text).foregroundStyle(Palette.ink) + Text(run.took.map { " · \($0)" } ?? "").foregroundStyle(Palette.ink3))
                    .font(Typeface.callout)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(Typeface.label).foregroundStyle(Palette.ink3)
            }
            .padding(.horizontal, 12).padding(.vertical, 9)
            .background(Palette.sunken.opacity(0.6), in: .rect(cornerRadius: 12, style: .continuous))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.trailing, 40)
        .accessibilityHint("Opens the run's details")
    }
}

// What the agent decided without the person: a small card with Fine and Change.
private struct DecidedCard: View {
    let item: ChatItem
    let open: OpenDecision?
    let fine: (OpenDecision) async -> Void
    let change: (String?) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            (Text("Decided: ").fontWeight(.semibold) + Text(sentence))
                .font(Typeface.callout).foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            if let why = item.why {
                Text(why).font(Typeface.footnote).foregroundStyle(Palette.ink2).fixedSize(horizontal: false, vertical: true)
            }
            if let open {
                HStack(spacing: 8) {
                    Button("Fine") { Task { await fine(open) } }.buttonStyle(.dibs)
                    Button("Change") { change(item.chose) }.buttonStyle(.dibs)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: 320, alignment: .leading)
        .background(Palette.surface, in: .rect(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Palette.hairline))
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var sentence: String {
        guard let chose = item.chose else { return item.text }
        return item.text.hasSuffix("?") ? "\(item.text.dropLast()): \(chose)." : "\(item.text) \(chose)."
    }
}

// To or from another agent: one gray line with an arrow; a tap shows all of it.
private struct BetweenLine: View {
    @Environment(PhoneStore.self) private var store
    let item: StreamItem
    let out: Bool
    @State private var whole = false

    var body: some View {
        Button { withAnimation(.snappy) { whole.toggle() } } label: {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: out ? "arrow.right" : "arrow.left").font(Typeface.label.weight(.bold)).foregroundStyle(Palette.ink3)
                (Text("\(store.known((out ? item.to : item.from) ?? "an agent")): ").fontWeight(.semibold) + Text(item.text))
                    .font(Typeface.footnote).foregroundStyle(Palette.ink2)
                    .lineLimit(whole ? nil : 1)
                    .multilineTextAlignment(.leading)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 6)
        .padding(.trailing, 40)
        .accessibilityLabel("\(out ? "To" : "From") \(store.known((out ? item.to : item.from) ?? "an agent")): \(item.text)")
    }
}

// An agent's message or the person's. Its badge says what kind it is; a long one shows its summary
// with More; pictures, files and polls sit with it; answers it offered sit under it.
private struct Bubble: View {
    @Environment(PhoneStore.self) private var store
    @Environment(\.openAttachment) private var openAttachment
    @Environment(\.editUnsent) private var editUnsent
    let item: ChatItem
    let all: [ChatItem]
    var first = true
    var last = true
    @State private var more = false

    // Past this a bubble reads as a page, not a message (iPad, landscape): Messages stops near here.
    static let widest: CGFloat = 520

    // A question still waiting on the person: the same ticket as the Inbox's, answered right here.
    private var open: Question? {
        guard item.kind == .ask, let q = item.question, q.open else { return nil }
        return store.question(q.id).flatMap { $0.state == .open ? $0 : nil }
    }

    var body: some View {
        if let open {
            QuestionCard(q: open, compact: true, attachments: item.attachments)
        } else if item.kind == .mine {
            mine
        } else {
            theirs
        }
    }

    // Rounded all round, but squared off toward the speaker where the run goes on, as in Messages.
    private func shape(mine: Bool) -> UnevenRoundedRectangle {
        let big: CGFloat = 20, small: CGFloat = 6
        return UnevenRoundedRectangle(
            topLeadingRadius: !mine && !first ? small : big,
            bottomLeadingRadius: !mine && !last ? small : big,
            bottomTrailingRadius: mine && !last ? small : big,
            topTrailingRadius: mine && !first ? small : big,
            style: .continuous)
    }

    // Agents write markdown: code, bold and links read as such; anything else stays as written.
    private func words(_ s: String) -> AttributedString {
        (try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(s)
    }

    private var mine: some View {
        VStack(alignment: .trailing, spacing: 4) {
            HStack(alignment: .center, spacing: 8) {
                if failed != nil {
                    Image(systemName: "exclamationmark.circle.fill")
                        .font(.body).foregroundStyle(Palette.accent)
                        .accessibilityHidden(true)
                }
                Text(words(item.text))
                    .font(Typeface.body)
                    .foregroundStyle(Palette.onInk)
                    .tint(Palette.onInk)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(Palette.ink, in: shape(mine: true))
                    // Sending reads a shade lighter until the Mac has it, as in Messages.
                    .opacity(item.outgoing == .sending ? 0.7 : 1)
                    .contextMenu { copy }
            }
            if let failed {
                notSent(failed)
            } else if last || item.outgoing == .sending, let status = item.shortDelivery {
                Text(status == "Delivered" && item.seen ? "Seen" : status)
                    .font(Typeface.label)
                    .foregroundStyle(item.queued ? Palette.accent : Palette.ink3)
                    .padding(.trailing, 4)
                    .contentTransition(.opacity)
            }
        }
        .frame(maxWidth: Self.widest, alignment: .trailing)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 48)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("You: \(item.text). \(failed.map { "Not sent. \($0)" } ?? item.delivery ?? item.shortDelivery ?? "")")
    }

    private var failed: String? {
        if case .failed(let why)? = item.outgoing { return why }
        return nil
    }

    // Why it wasn't sent, and the two ways on: send it again, or take its words back to change them.
    private func notSent(_ why: String) -> some View {
        VStack(alignment: .trailing, spacing: 6) {
            Text("Not sent. \(why)")
                .font(Typeface.footnote).foregroundStyle(Palette.accent)
                .multilineTextAlignment(.trailing)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Button("Edit") {
                    if let id = item.messageId, let w = store.unsend(id) { editUnsent(w) }
                }
                .buttonStyle(.dibs)
                Button("Try again") { if let id = item.messageId { store.retry(id) } }
                    .buttonStyle(.dibsPrimary)
            }
        }
        .padding(.trailing, 4)
    }

    private var theirs: some View {
        VStack(alignment: .leading, spacing: 6) {
            let pictures = item.attachments.filter(\.visual)
            if !pictures.isEmpty { PictureGrid(items: pictures, open: openAttachment) }
            if !item.text.isEmpty && item.poll == nil { textBubble }
            ForEach(item.attachments.filter { !$0.visual }) { a in AttachmentCard(attachment: a) }
            if let p = item.poll { PollCard(poll: p, asker: item.to, fallbackQuestion: item.text) }
            if !item.options.isEmpty { options }
            if let q = item.question, !q.open { closedQuestion(q) }
        }
        .frame(maxWidth: Self.widest, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.trailing, 48)
    }

    private var textBubble: some View {
        VStack(alignment: .leading, spacing: 4) {
            if item.badge == "done" {
                Label("Done", systemImage: "checkmark").font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.working).labelStyle(TightLabel())
            } else if item.badge == "needs-you" {
                Text("Needs you").font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.accent)
            }
            if let summary = item.summary, let body = item.body {
                Text(words(summary)).font(Typeface.body.weight(.medium)).foregroundStyle(Palette.ink)
                // Short and medium messages show whole; only a long one folds, to its first lines.
                let start = Timeline.folded(summary, body: body)
                MarkdownBlocks(text: more ? body : start ?? body, compact: true).padding(.top, 4)
                if start != nil { unfold(summary, body: body) }
            } else {
                Text(words(item.text)).font(Typeface.body).foregroundStyle(Palette.ink)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(Palette.theirs, in: shape(mine: false))
        .contextMenu { copy }
        .accessibilityElement(children: .combine)
    }

    // Under a folded message: the rest in place, or in the reader when it's very long.
    @ViewBuilder private func unfold(_ summary: String, body: String) -> some View {
        let label = Group {
            if body.count > Timeline.longBody {
                Label("Read all of it", systemImage: "chevron.right")
            } else {
                Label(more ? "Show less" : "Show all of it", systemImage: more ? "chevron.up" : "chevron.down")
            }
        }
        .font(Typeface.callout.weight(.semibold))
        .foregroundStyle(Palette.ink)
        .labelStyle(TrailingIcon())
        .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
        .contentShape(.rect)
        VStack(alignment: .leading, spacing: 0) {
            Rectangle().fill(Palette.hairline).frame(height: 1).padding(.top, 6)
            if body.count > Timeline.longBody {
                NavigationLink(value: Route.reader(Attachment.text(summary, body: body, id: item.id))) { label }
                    .buttonStyle(.plain)
            } else {
                Button { withAnimation(.snappy) { more.toggle() } } label: { label }
                    .buttonStyle(.plain)
            }
        }
    }

    // Answers that came with this message: each one tap (and Face ID), until one is picked.
    @ViewBuilder private var options: some View {
        if let picked = Timeline.answered(item, in: all) {
            Label("You answered \(picked)", systemImage: "arrowshape.turn.up.left.fill")
                .font(Typeface.footnote).foregroundStyle(Palette.ink2).padding(.leading, 6)
        } else if store.canTalk {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { optionButtons }
                VStack(alignment: .leading, spacing: 8) { optionButtons }
            }
        }
    }

    // Sent at once: the pick shows as the person's bubble (Sending, then Delivered) and the
    // buttons turn into "You answered".
    private var optionButtons: some View {
        ForEach(item.options, id: \.self) { o in
            Button(o) { store.reply(item.to, option: o, answering: item.messageId) }
                .buttonStyle(.dibs)
        }
    }

    @ViewBuilder private func closedQuestion(_ q: ChatQuestion) -> some View {
        Group {
            if let answer = q.answer {
                Label("You answered \(answer)", systemImage: "arrowshape.turn.up.left.fill").foregroundStyle(Palette.ink2)
            } else {
                Text(q.state == "dismissed" ? "Closed without an answer." : "No answer came.").foregroundStyle(Palette.ink3)
            }
        }
        .font(Typeface.footnote)
        .padding(.leading, 6)
    }

    private var copy: some View {
        Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = item.text }
    }
}

// The box at the foot of a thread, on a solid bar: the conversation ends above it and never
// shows through. Hidden, with one line, when this phone can only read.
private struct Composer: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav
    let to: String
    let reach: Reach
    @Binding var text: String
    let focusTick: Int
    var focused: FocusState<Bool>.Binding
    // Scrolls the conversation to a message, by its id.
    var jump: (String) -> Void = { _ in }
    @State private var sent = 0

    var body: some View {
        Group {
            if let line = store.talkLine {
                DoOnMac(text: line, command: store.level.limitCommand)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                box
            }
        }
        .background(Palette.canvas.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { Rectangle().fill(Palette.hairline).frame(height: 0.5) }
    }

    private var empty: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private var box: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Said while typing, and only to an agent that won't see it soon.
            if focused.wrappedValue && (reach == .idle || reach == .ended) {
                Text(Picture.reachLine(reach)).font(Typeface.footnote).foregroundStyle(Palette.ink2).padding(.horizontal, 6)
            }
            // The agent asked a yes or no question in its own words: answer it in one tap, with the
            // question itself right above, since the message may have scrolled away.
            let replies = Timeline.quickReplies(store.conversation(to))
            if !replies.isEmpty && empty, let asked = Timeline.asked(store.conversation(to)) {
                Button { jump(asked.id) } label: {
                    Text(asked.line)
                        .font(Typeface.callout).foregroundStyle(Palette.ink)
                        .lineLimit(2).multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.leading, 11)
                        .overlay(alignment: .leading) { Capsule().fill(Palette.ink3).frame(width: 3) }
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 4)
                .accessibilityLabel("Question: \(asked.line)")
                .accessibilityHint("Shows the message it's in")
                .transition(.opacity.combined(with: .move(edge: .bottom)))
                HStack(spacing: 8) {
                    ForEach(replies, id: \.self) { r in
                        Button(r) { send(r) }
                            .font(Typeface.callout.weight(.semibold))
                            .buttonStyle(.dibs)
                    }
                }
                .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
            // One field with the send button inside it, as in Messages.
            HStack(alignment: .bottom, spacing: 6) {
                TextField("Message", text: $text, axis: .vertical)
                    .font(Typeface.body)
                    .lineLimit(1 ... 6)
                    .focused(focused)
                    .padding(.leading, 16)
                    .padding(.vertical, 10)
                if !empty {
                    Button { send() } label: {
                        Image(systemName: "arrow.up")
                            .font(.callout.weight(.bold))
                            .foregroundStyle(.white)
                            .frame(width: 32, height: 32)
                            .background(Palette.accent, in: Circle())
                    }
                    .buttonStyle(.plain)
                    .padding(.trailing, 5)
                    .padding(.bottom, 5)
                    .transition(.scale(scale: 0.5).combined(with: .opacity))
                    .accessibilityLabel("Send")
                }
            }
            .frame(minHeight: 42)
            .background(Palette.surface, in: .rect(cornerRadius: 21, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 21, style: .continuous).strokeBorder(Palette.hairline))
            .animation(.snappy(duration: 0.2), value: empty)
        }
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .padding(.bottom, 8)
        .frame(maxWidth: 760)
        .frame(maxWidth: .infinity)
        .sensoryFeedback(.impact(weight: .light), trigger: sent)
        .onChange(of: focusTick) { focused.wrappedValue = true }
        // Cmd-Return sends.
        .onChange(of: nav.pressed) { _, press in
            if press?.key == .send, nav.openAgent == to, !empty { send() }
        }
    }

    // On screen at once (Sending), the field cleared for the next one. A message that fails stays
    // on its bubble with Try again and Edit, so nothing typed is lost.
    private func send(_ reply: String? = nil) {
        let words = (reply ?? text).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        store.send(to, words)
        if reply == nil { text = "" }
        sent += 1
    }
}

// The decisions the agent made without the person, still open: each with Fine and Change.
private struct DecisionsSheet: View {
    @Environment(\.dismiss) private var dismiss
    let decisions: [OpenDecision]
    let fine: (OpenDecision) async -> Void
    let change: (OpenDecision) -> Void

    var body: some View {
        NavigationStack {
            List {
                ForEach(decisions) { d in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(d.text).font(Typeface.body).foregroundStyle(Palette.ink).fixedSize(horizontal: false, vertical: true)
                        if let c = d.chose {
                            (Text("Went with ").foregroundStyle(Palette.ink2) + Text(c).fontWeight(.semibold).foregroundStyle(Palette.ink))
                                .font(Typeface.callout)
                        }
                        if let why = d.why { Text(why).font(Typeface.footnote).foregroundStyle(Palette.ink2) }
                        HStack(spacing: 8) {
                            Button("Fine") { Task { await fine(d); if decisions.count <= 1 { dismiss() } } }.buttonStyle(.dibs)
                            Button("Change") { change(d) }.buttonStyle(.dibs)
                        }
                        .padding(.top, 2)
                    }
                    .padding(.vertical, 4)
                    .listRowBackground(Palette.surface)
                }
            }
            .scrollContentBackground(.hidden)
            .backdrop()
            .navigationTitle("Made without you")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}
