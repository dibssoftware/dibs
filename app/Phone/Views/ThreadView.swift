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

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    StatusBanners(hold: false)
                    if who.isSub { subLine }
                    if let thread, thread.about != nil || thread.task != nil || !Describe.myJobs(thread, board: store.board).isEmpty {
                        AboutCard(thread: thread, sub: who.isSub)
                    }
                    if let thread { AgentPosts(thread: thread) }
                    // Texts in a row read as one run, as in Messages: close together, the status under the last
                    // (or under any whose status differs from the next).
                    ForEach(Array(items.enumerated()), id: \.element.id) { i, item in
                        let next = i + 1 < items.count ? items[i + 1] : nil
                        let prev = i > 0 ? items[i - 1] : nil
                        let runOn = item.kind == .mine && next?.kind == .mine
                        Bubble(item: item, name: who.name, status: runOn && next?.shortDelivery == item.shortDelivery ? nil : item.shortDelivery)
                            .padding(.top, item.kind == .mine && prev?.kind == .mine ? -7 : 0)
                    }
                    if items.isEmpty {
                        Text("Nothing between you and \(who.name) yet. What you write reaches it as your words.")
                            .font(Typeface.callout).foregroundStyle(Palette.ink2)
                            .padding(.top, 12)
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .defaultScrollAnchor(.bottom)
            .scrollEdgeEffectStyle(.hard, for: .top)
            .onChange(of: items.count) { reader.scrollTo("end", anchor: .bottom) }
        }
        .backdrop()
        .safeAreaInset(edge: .bottom) { Composer(to: to, reach: thread?.reach ?? .working) }
        .navigationTitle(who.name)
        .navigationBarTitleDisplayMode(.inline)
        // A solid bar, the canvas's color: the conversation never shows through the title.
        .toolbarBackground(Palette.canvas, for: .navigationBar)
        .toolbarBackgroundVisibility(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                // What it's for leads, as everywhere else; its name and state under it.
                VStack(spacing: 1) {
                    HStack(spacing: 5) {
                        Text(thread.flatMap(Describe.headline) ?? who.name).font(Typeface.headline).foregroundStyle(Palette.ink).lineLimit(1)
                        if who.isSub { SubMark() }
                    }
                    if let thread {
                        (Text(Describe.headline(thread) != nil ? "\(who.name) · " : "").foregroundStyle(Palette.ink3)
                            + Text(Inbox.state(of: thread)).foregroundStyle(thread.reach.hears ? Palette.working : Palette.ink3))
                            .font(Typeface.footnote)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: 260)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(who.spoken), \(thread.map(Inbox.state(of:)) ?? "")")
                .accessibilityAddTraits(.isHeader)
            }
        }
        .onAppear { store.opened(to) }
        .onChange(of: thread?.last) { store.opened(to) }
        .refreshable { await store.refreshNow() }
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
    var status: String?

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

    private var mine: some View {
        VStack(alignment: .trailing, spacing: 4) {
            Text(item.text)
                .font(Typeface.body)
                .foregroundStyle(Palette.ink)
                .padding(.horizontal, 13)
                .padding(.vertical, 9)
                .background(Palette.mine, in: .rect(cornerRadius: 18))
            if let status {
                Text(status).font(Typeface.footnote).foregroundStyle(item.queued ? Palette.accent : Palette.ink3)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 48)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("You: \(item.text). \(item.delivery ?? "")")
    }

    private var theirs: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(item.text)
                .font(Typeface.body)
                .foregroundStyle(Palette.ink)
                .textSelection(.enabled)
            if let q = item.question {
                if q.open {
                    NavigationLink(value: Route.question(q.id)) {
                        Text("Answer").font(Typeface.callout.weight(.semibold))
                    }
                    .buttonStyle(.dibsPrimary)
                } else if let answer = q.answer {
                    Text("You answered: \(answer)").font(Typeface.footnote).foregroundStyle(Palette.ink2)
                } else {
                    Text(q.state == "dismissed" ? "You let it go." : "Closed without an answer.").font(Typeface.footnote).foregroundStyle(Palette.ink3)
                }
            }
            Text(item.date, format: .relative(presentation: .named)).font(Typeface.footnote).foregroundStyle(Palette.ink3)
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 10)
        .background(Palette.surface, in: .rect(cornerRadius: 18))
        .overlay(alignment: .leading) {
            if item.kind == .ask && item.question?.open == true {
                Capsule().fill(Palette.accent).frame(width: 3).padding(.vertical, 12)
            }
        }
        .padding(.trailing, 32)
        .accessibilityElement(children: .contain)
    }

    private var decided: some View {
        Text("Decided without you: \(item.text)\(item.chose.map { " Chose \($0)." } ?? "")")
            .font(Typeface.footnote)
            .foregroundStyle(Palette.ink2)
            .frame(maxWidth: .infinity, alignment: .center)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 24)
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
                GlassEffectContainer(spacing: 8) {
                    HStack(alignment: .bottom, spacing: 8) {
                        TextField("Message", text: $text, axis: .vertical)
                            .font(Typeface.body)
                            .lineLimit(1 ... 6)
                            .focused($focused)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)
                            .card(radius: 20)
                        let empty = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        Button {
                            Task { await send() }
                        } label: {
                            Image(systemName: sending ? "ellipsis" : "arrow.up")
                                .font(.body.weight(.bold))
                                .foregroundStyle(empty ? Palette.ink3 : .white)
                                .frame(width: 42, height: 42)
                                .background(empty ? Palette.sunken : Palette.accent, in: Circle())
                                .overlay(Circle().strokeBorder(empty ? Palette.hairline : .clear, lineWidth: 1))
                                .contentShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .animation(.snappy(duration: 0.18), value: empty)
                        .disabled(sending || empty)
                        .accessibilityLabel(sending ? "Sending" : "Send")
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .sensoryFeedback(.success, trigger: sent)
        }
    }

    private func send() async {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        sending = true
        if await store.tell(to, words) {
            text = ""
            sent += 1
        }
        sending = false
    }
}
