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
    @State private var look: Preview?
    // When each of the agent's bubbles came on screen, for marking it seen after a second.
    @State private var onScreen: [String: Date] = [:]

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
            .safeAreaBar(edge: .top) { bars }
            .backdrop()
            .safeAreaInset(edge: .bottom) {
                Composer(to: to, reach: thread?.reach ?? .working, text: $draft, focusTick: focus)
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
            // The sheet over a raised keyboard was half hidden (TestFlight feedback, build 8).
            .onChange(of: about) { _, open in
                if open { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
            }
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
                if !picture.helpers.isEmpty || !decisions.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        if !picture.helpers.isEmpty {
                            NavigationLink(value: Route.helpers(to)) {
                                Pill(text: "\(picture.helpers.count) helper\(picture.helpers.count == 1 ? "" : "s")", icon: "person.2")
                            }
                            .buttonStyle(.plain)
                        }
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
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .scrollEdgeEffectStyle(.soft, for: .top)
            .onChange(of: entries.count) { withAnimation(.snappy) { reader.scrollTo("end", anchor: .bottom) } }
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

    // QuickLook over every picture and PDF in the conversation, starting at this one.
    private func open(_ a: Attachment) async {
        let list = [.image, .video, .pdf].contains(a.kind) ? previewable : [a]
        var urls: [URL] = []
        var start = 0
        for item in list {
            guard let url = try? await store.fetch(item) else {
                if item == a { store.notice = PhoneStore.FileError.gone.errorDescription }
                continue
            }
            if item == a { start = urls.count }
            urls.append(url)
        }
        guard !urls.isEmpty else { return }
        look = Preview(urls: urls, start: start)
    }
}

struct Preview: Identifiable {
    var urls: [URL]
    var start: Int
    var id: String { urls.map(\.path).joined() + "\(start)" }
}

extension EnvironmentValues {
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

    // "Working · poker"; a helper: "Helper of Poker hand tracker".
    private var under: String {
        if let parent = picture?.parent ?? AgentTree.parent(of: to) { return "Helper of \(store.known(parent))" }
        return [picture?.state.word, to].compactMap { $0 }.joined(separator: " · ")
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
    let item: ChatItem
    let all: [ChatItem]
    var first = true
    var last = true
    @State private var more = false
    @State private var sending: String?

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
        VStack(alignment: .trailing, spacing: 3) {
            Text(words(item.text))
                .font(Typeface.body)
                .foregroundStyle(Palette.onInk)
                .tint(Palette.onInk)
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(Palette.ink, in: shape(mine: true))
                .contextMenu { copy }
            if last, let status = item.shortDelivery {
                Text(status == "Delivered" && item.seen ? "Seen" : status)
                    .font(Typeface.label)
                    .foregroundStyle(item.queued ? Palette.accent : Palette.ink3)
                    .padding(.trailing, 4)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 56)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("You: \(item.text). \(item.delivery ?? "")")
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
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.trailing, 56)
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
                if more { MarkdownBlocks(text: body, compact: true).padding(.top, 4) }
                if body.count > Timeline.longBody {
                    NavigationLink("More", value: Route.reader(Attachment.text(summary, body: body, id: item.id)))
                        .font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
                } else {
                    Button(more ? "Less" : "More") { withAnimation(.snappy) { more.toggle() } }
                        .font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2).buttonStyle(.plain)
                }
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

    private var optionButtons: some View {
        ForEach(item.options, id: \.self) { o in
            Button {
                Task {
                    sending = o
                    _ = await store.reply(item.to, option: o, answering: item.messageId)
                    sending = nil
                }
            } label: {
                HStack(spacing: 6) {
                    Text(o)
                    if sending == o { ProgressView().controlSize(.small) }
                }
            }
            .buttonStyle(.dibs)
            .disabled(sending != nil)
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

// The box at the foot of a thread. Hidden, with one line, when this phone can only read.
private struct Composer: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav
    let to: String
    let reach: Reach
    @Binding var text: String
    let focusTick: Int
    @State private var sending = false
    @State private var sent = 0
    @FocusState private var focused: Bool

    var body: some View {
        if let line = store.talkLine {
            DoOnMac(text: line, command: store.level.limitCommand)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.bar)
        } else {
            VStack(alignment: .leading, spacing: 6) {
                // Said while typing, and only to an agent that won't see it soon.
                if focused && (reach == .idle || reach == .ended) {
                    Text(Picture.reachLine(reach)).font(Typeface.footnote).foregroundStyle(Palette.ink2).padding(.horizontal, 6)
                }
                let empty = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                // The agent asked a yes or no question in its own words: answer it in one tap.
                let replies = Timeline.quickReplies(store.conversation(to))
                if !replies.isEmpty && empty && !sending {
                    HStack(spacing: 8) {
                        ForEach(replies, id: \.self) { r in
                            Button(r) { Task { await send(r) } }
                                .font(Typeface.callout.weight(.semibold))
                                .buttonStyle(.glass)
                        }
                    }
                    .padding(.horizontal, 2)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                }
                // One glass field with the send button inside it, as in Messages.
                GlassEffectContainer(spacing: 8) {
                    HStack(alignment: .bottom, spacing: 6) {
                        TextField("Message", text: $text, axis: .vertical)
                            .font(Typeface.body)
                            .lineLimit(1 ... 6)
                            .focused($focused)
                            .padding(.leading, 16)
                            .padding(.vertical, 11)
                        if !empty || sending {
                            Button {
                                Task { await send() }
                            } label: {
                                Image(systemName: sending ? "ellipsis" : "arrow.up")
                                    .font(.callout.weight(.bold))
                                    .frame(width: 30, height: 30)
                            }
                            .buttonStyle(.glassProminent)
                            .buttonBorderShape(.circle)
                            .tint(Palette.accent)
                            .disabled(sending || empty)
                            .padding(.trailing, 5)
                            .padding(.bottom, 5)
                            .transition(.scale(scale: 0.5).combined(with: .opacity))
                            .accessibilityLabel(sending ? "Sending" : "Send")
                        }
                    }
                    .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 22))
                }
                .animation(.snappy(duration: 0.2), value: empty)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: 760)
            .frame(maxWidth: .infinity)
            .sensoryFeedback(.success, trigger: sent)
            .onChange(of: focusTick) { focused = true }
            // ⌘Return sends.
            .onChange(of: nav.pressed) { _, press in
                let typed = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                if press?.key == .send, nav.openAgent == to, typed { Task { await send() } }
            }
        }
    }

    private func send(_ reply: String? = nil) async {
        let words = (reply ?? text).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        sending = true
        if await store.tell(to, words) {
            if reply == nil { text = "" }
            sent += 1
        }
        sending = false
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
