import SwiftUI

// One agent's conversation with the person, and a box to write to it.
struct ThreadView: View {
    @Environment(PhoneStore.self) private var store
    let to: String

    private var thread: AgentThread? { store.thread(to) }
    private var items: [ChatItem] { store.conversation(to) }
    private var who: Inbox.Who { store.who(to) }

    // Which session a subagent belongs to, with a way to its main agent's conversation.
    private var subLine: some View {
        HStack(spacing: 6) {
            Image(systemName: "arrow.turn.left.up").foregroundStyle(Palette.ink3).accessibilityHidden(true)
            Text("A subagent in").foregroundStyle(Palette.ink2)
            if let parent = who.parent, store.thread(parent) != nil {
                NavigationLink(parent, value: Route.thread(parent)).fontWeight(.semibold)
            } else {
                Text(who.parent ?? "").fontWeight(.semibold).foregroundStyle(Palette.ink2)
            }
        }
        .font(Typeface.footnote)
        .padding(.bottom, 4)
    }

    @State private var posts: [ProgressPost] = []
    @State private var about = false

    private var entries: [Timeline.Entry] { Timeline.build(items, posts: posts) }
    private var working: Bool { thread.map { Describe.now($0) != nil } ?? false }

    var body: some View {
        conversation
        // A bar of its own under the title: the conversation scrolls beneath it, as beneath the title.
        .safeAreaBar(edge: .top) {
            if let thread { WorkStrip(thread: thread) { about = true } }
        }
        .backdrop()
        .safeAreaInset(edge: .bottom) { Composer(to: to, reach: thread?.reach ?? .working) }
        .toolbar(.hidden, for: .tabBar)
        .modifier(Chrome(thread: thread, who: who, about: $about))
        .sheet(isPresented: $about) { aboutSheet }
        // The sheet over a raised keyboard was half hidden (TestFlight feedback, build 8).
        .onChange(of: about) { _, open in
            if open { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
        }
        .onAppear { store.opened(to) }
        .onChange(of: thread?.last) { store.opened(to) }
        // Again whenever its task moves on or it says something, so a new post shows without a pull.
        .task(id: "\(thread?.task?.at ?? 0) \(thread?.last ?? 0)") { await loadPosts() }
    }

    private var conversation: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    StatusBanners(hold: false).padding(.bottom, 10)
                    ForEach(entries) { e in
                        row(e).padding(.top, gap(e))
                    }
                    if items.isEmpty && posts.isEmpty {
                        Text("Nothing between you and \(who.name) yet. What you write reaches it as your words.")
                            .font(Typeface.callout).foregroundStyle(Palette.ink2)
                            .padding(.top, 12)
                    }
                    if working {
                        Typing().padding(.top, 12).transition(.opacity.combined(with: .scale(scale: 0.8, anchor: .bottomLeading)))
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .animation(.snappy, value: working)
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .scrollEdgeEffectStyle(.soft, for: .top)
            .onChange(of: entries.count) { withAnimation(.snappy) { reader.scrollTo("end", anchor: .bottom) } }
        }
        .refreshable { await store.refreshNow(); await loadPosts() }
    }

    @ViewBuilder private var aboutSheet: some View {
        if let thread {
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        if who.isSub { subLine }
                        AboutCard(thread: thread, sub: who.isSub)
                        AgentPosts(thread: thread)
                    }
                    .padding(16)
                }
                .backdrop()
                .navigationTitle(who.name)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { about = false } } }
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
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
            Bubble(item: item, name: who.name, first: first, last: last)
        case .post(let p):
            PostLine(post: p)
        }
    }

    // Close within a run, apart between runs, as in Messages.
    private func gap(_ e: Timeline.Entry) -> CGFloat {
        switch e {
        case .time: 14
        case .text(_, let first, _): first ? 10 : 2
        case .post: 8
        }
    }

    private func loadPosts() async {
        guard let thread else { return }
        // One post this app can't read doesn't cost the rest.
        guard let list = await store.read([Lenient<ProgressPost>].self, "/api/posts") else { return }
        posts = Describe.posts(thread, list.compactMap(\.value))
    }
}


// The title bar: what the agent is for, its name and state under it; tapping it shows everything
// about the agent, as a contact card does in Messages. Solid, the canvas's color.
private struct Chrome: ViewModifier {
    let thread: AgentThread?
    let who: Inbox.Who
    @Binding var about: Bool

    func body(content: Content) -> some View {
        content
            .navigationTitle(who.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Palette.canvas, for: .navigationBar)
            .toolbarBackgroundVisibility(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    // What it's for leads, as everywhere else; its name and state under it. Tapping it
                    // shows everything about the agent, as a contact card does in Messages.
                    Button { about = true } label: {
                        VStack(spacing: 1) {
                            HStack(spacing: 5) {
                                Text(thread.flatMap(Describe.headline) ?? who.name).font(Typeface.headline).foregroundStyle(Palette.ink).lineLimit(1)
                                if who.isSub { SubMark() }
                            }
                            if let thread {
                                (Text(Describe.headline(thread) != nil ? "\(who.name) · " : "").foregroundStyle(Palette.ink3)
                                    + Text(Inbox.state(of: thread)).foregroundStyle(thread.reach.hears ? Palette.working : Palette.ink3)
                                    + Text(" \(Image(systemName: "chevron.right"))").foregroundStyle(Palette.ink3))
                                    .font(Typeface.footnote)
                                    .lineLimit(1)
                            }
                        }
                        .frame(maxWidth: 260)
                    }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(who.spoken), \(thread.map(Inbox.state(of:)) ?? "")")
                    .accessibilityHint("Shows what it's for, what it's doing and what it was asked")
                    .accessibilityAddTraits([.isHeader, .isButton])
                }
            }
    }
}

// Under the title: what the agent is doing this minute, else the task it's on, in one line that
// stays put while the conversation scrolls. Tapping it shows everything about the agent.
private struct WorkStrip: View {
    let thread: AgentThread
    let open: () -> Void

    var body: some View {
        let now = Describe.now(thread)
        let task = Describe.task(thread)
        if now != nil || task != nil {
            Button(action: open) {
                HStack(spacing: 10) {
                    if now != nil {
                        Pulse(color: Palette.working)
                    } else {
                        Image(systemName: task?.done == true ? "checkmark.circle.fill" : "circle.dotted")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(task?.done == true ? Palette.working : task?.late == true ? Palette.accent : Palette.ink3)
                    }
                    VStack(alignment: .leading, spacing: 1) {
                        Text(now?.text ?? task?.text ?? "")
                            .font(Typeface.callout.weight(.medium))
                            .foregroundStyle(Palette.ink)
                            .lineLimit(1)
                        if let task, now != nil || task.name != nil {
                            Text([task.name, now != nil ? task.text : nil, task.due].compactMap { $0 }.joined(separator: " · "))
                                .font(Typeface.footnote)
                                .foregroundStyle(task.late ? Palette.accent : Palette.ink3)
                                .lineLimit(1)
                        }
                    }
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Palette.ink3)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
                .glassEffect(.regular.tint(Palette.canvas.opacity(0.7)).interactive(), in: .rect(cornerRadius: 18))
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 12)
            .padding(.top, 6)
            .padding(.bottom, 4)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel([now.map { "Now: \($0.text)" }, task.map { "Task: \($0.name.map { "\($0), " } ?? "")\($0.text)\($0.due.map { ", \($0)" } ?? "")" }].compactMap { $0 }.joined(separator: ". "))
            .accessibilityAddTraits(.isButton)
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

// Three dots in a bubble while the agent works, where its next text will appear.
private struct Typing: View {
    var body: some View {
        HStack(spacing: 4) {
            ForEach(0 ..< 3, id: \.self) { i in
                Circle().fill(Palette.ink3).frame(width: 7, height: 7)
                    .phaseAnimator([0.35, 1.0]) { dot, o in dot.opacity(o) } animation: { _ in
                        .easeInOut(duration: 0.55).delay(Double(i) * 0.18)
                    }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(Palette.theirs, in: .rect(cornerRadius: 20))
        .accessibilityLabel("Working")
    }
}

// One progress post, between the texts at the time it was posted: the agent's own words on what
// it did, small, so the conversation stays the conversation.
private struct PostLine: View {
    let post: ProgressPost
    @State private var whole = false

    var body: some View {
        let state = post.state
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: state == "done" ? "checkmark.circle.fill" : state == "blocked" ? "exclamationmark.circle.fill" : "arrow.right.circle")
                .font(.caption.weight(.semibold))
                .foregroundStyle(state == "done" ? Palette.working : state == "blocked" ? Palette.accent : Palette.ink3)
            (Text(post.task.map { "\($0)\(state == "doing" ? "" : ", \(state)"): " } ?? (state == "doing" ? "" : "\(state.capitalized): "))
                .font(Typeface.footnote.weight(.semibold))
                .foregroundStyle(state == "blocked" ? Palette.accent : Palette.ink2)
             + Text(post.text).font(Typeface.footnote).foregroundStyle(Palette.ink2))
                .lineLimit(whole ? nil : 2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 6)
        .padding(.trailing, 40)
        .contentShape(.rect)
        .onTapGesture { withAnimation(.snappy) { whole.toggle() } }
        .contextMenu { Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = post.text } }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Progress\(post.task.map { " on \($0)" } ?? ""), \(state): \(post.text)")
    }
}

// Who this agent is, above the conversation: what it's for, where it works, what it's doing,
// the task it's on, its jobs, and what it was asked, so the person writes with all that in view.
private struct AboutCard: View {
    @Environment(PhoneStore.self) private var store
    @State private var fullAsk = false
    let thread: AgentThread
    let sub: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // The title bar says what it's for in one line; a longer one is here whole.
            if let h = Describe.headline(thread), h.count > 34 {
                Text(h).font(Typeface.headline).foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(alignment: .leading, spacing: 3) {
                // "Explorer: changes nothing" says something; a general helper's line doesn't.
                if sub, !["general-purpose", "claude"].contains(thread.about?.kind ?? ""), let k = AgentAbout.kindLine(thread.about?.kind) { fact(k) }
                if let f = Describe.facts(thread) { fact(f) }
                if sub, let lead = thread.about?.lead { fact("Working for: \(lead)") }
            }
            if let now = Describe.now(thread) {
                Label {
                    Text(now.text).font(Typeface.callout).foregroundStyle(Palette.ink)
                } icon: {
                    Image(systemName: "waveform").foregroundStyle(Palette.working)
                        .symbolEffect(.variableColor.iterative, options: .repeating)
                }
                .labelStyle(TightLabel())
                .accessibilityLabel("Now: \(now.text)")
            }
            if let task = Describe.task(thread) { TaskBox(task: task) }
            AgentJobs(thread: thread)
            if let asked = thread.about?.asked {
                VStack(alignment: .leading, spacing: 4) {
                    Text(sub ? "ITS BRIEF" : "WHAT IT WAS ASKED")
                        .font(Typeface.label).tracking(0.5).foregroundStyle(Palette.ink3)
                    Text(asked)
                        .font(Typeface.footnote).foregroundStyle(Palette.ink2)
                        .lineLimit(fullAsk ? nil : 3)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                    if asked.count > 160 {
                        Button(fullAsk ? "Show less" : "Show all") { withAnimation(.snappy) { fullAsk.toggle() } }
                            .font(Typeface.footnote.weight(.semibold))
                    }
                }
                .padding(.top, 4)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
        .padding(.bottom, 6)
    }

    private func fact(_ s: String) -> some View {
        Text(s).font(Typeface.footnote).foregroundStyle(Palette.ink3)
    }
}

private struct Bubble: View {
    @Environment(PhoneStore.self) private var store
    let item: ChatItem
    let name: String
    var first = true
    var last = true

    // A question still waiting on the person: the same ticket as Needs you, answered right here.
    private var open: Question? {
        guard item.kind == .ask, let q = item.question, q.open else { return nil }
        return store.question(q.id).flatMap { $0.state == .open ? $0 : nil }
    }

    var body: some View {
        if let open {
            QuestionCard(q: open, compact: true)
        } else {
            switch item.kind {
            case .mine: mine
            case .decided: decided
            case .note, .ask: theirs
            }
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
    private var words: AttributedString {
        (try? AttributedString(markdown: item.text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(item.text)
    }

    private var mine: some View {
        VStack(alignment: .trailing, spacing: 3) {
            Text(words)
                .font(Typeface.body)
                .foregroundStyle(Palette.onInk)
                .tint(Palette.onInk)
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(Palette.ink, in: shape(mine: true))
                .contextMenu { copy }
            if last, let status = item.shortDelivery {
                Text(status)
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
        VStack(alignment: .leading, spacing: 4) {
            Text(words)
                .font(Typeface.body)
                .foregroundStyle(Palette.ink)
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(Palette.theirs, in: shape(mine: false))
                .contextMenu { copy }
            if let q = item.question {
                Group {
                    if q.open {
                        NavigationLink(value: Route.question(q.id)) {
                            Text("Answer").font(Typeface.callout.weight(.semibold))
                        }
                        .buttonStyle(.dibsPrimary)
                    } else if let answer = q.answer {
                        Label("You answered \(answer)", systemImage: "arrowshape.turn.up.left.fill")
                            .font(Typeface.footnote).foregroundStyle(Palette.ink2)
                    } else {
                        Text(q.state == "dismissed" ? "You let it go." : "Closed without an answer.").font(Typeface.footnote).foregroundStyle(Palette.ink3)
                    }
                }
                .padding(.leading, 6)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.trailing, 56)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(name): \(item.text)")
    }

    private var copy: some View {
        Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = item.text }
    }

    private var decided: some View {
        Text("Decided without you: \(item.text)\(item.chose.map { " Chose \($0)." } ?? "")")
            .font(Typeface.footnote)
            .foregroundStyle(Palette.ink3)
            .frame(maxWidth: .infinity, alignment: .center)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 24)
            .padding(.vertical, 4)
    }
}

// The box at the foot of a thread. Hidden, with one line, when this phone can only read.
private struct Composer: View {
    @Environment(PhoneStore.self) private var store
    let to: String
    let reach: Reach
    @State private var text = ""
    @State private var sending = false
    @State private var sent = 0
    @FocusState private var focused: Bool

    var body: some View {
        if let line = store.talkLine {
            Text(line)
                .font(Typeface.footnote)
                .foregroundStyle(Palette.ink2)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.bar)
        } else {
            VStack(alignment: .leading, spacing: 6) {
                // Said before sending, not after: a message to an agent that isn't listening waits.
                if focused && !reach.hears {
                    Text(reach.sentence).font(Typeface.footnote).foregroundStyle(Palette.ink2).padding(.horizontal, 6)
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
                        TextField("Message \(store.who(to).name)", text: $text, axis: .vertical)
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
            .sensoryFeedback(.success, trigger: sent)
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
