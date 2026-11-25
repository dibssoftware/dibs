import SwiftUI

// One agent's conversation with the person, and a box to write to it.
struct ThreadView: View {
    @Environment(PhoneStore.self) private var store
    let to: String

    private var thread: AgentThread? { store.thread(to) }
    private var items: [ChatItem] { store.conversation(to) }

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    if let line = store.connectionLine { Text(line).font(Typeface.footnote).foregroundStyle(Palette.ink2) }
                    ForEach(items) { Bubble(item: $0, name: thread.map(store.name(of:)) ?? to) }
                    if items.isEmpty {
                        Text("Nothing between you and \(thread.map(store.name(of:)) ?? to) yet.")
                            .font(Typeface.callout).foregroundStyle(Palette.ink2)
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .defaultScrollAnchor(.bottom)
            .onChange(of: items.count) { reader.scrollTo("end", anchor: .bottom) }
        }
        .background(Palette.canvas)
        .safeAreaInset(edge: .bottom) { Composer(to: to, reach: thread?.reach ?? .working) }
        .navigationTitle(thread.map(store.name(of:)) ?? to)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 0) {
                    Text(thread.map(store.name(of:)) ?? to).font(Typeface.headline).lineLimit(1)
                    if let thread { Text(Inbox.state(of: thread)).font(Typeface.footnote).foregroundStyle(Palette.ink2) }
                }
                .accessibilityElement(children: .combine)
            }
        }
        .onAppear { store.opened(to) }
        .onChange(of: thread?.last) { store.opened(to) }
        .refreshable { await store.refreshNow() }
    }
}

private struct Bubble: View {
    let item: ChatItem
    let name: String

    var body: some View {
        switch item.kind {
        case .mine: mine
        case .decided: decided
        case .note, .ask: theirs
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
            if let delivery = item.delivery {
                Text(delivery).font(Typeface.footnote).foregroundStyle(item.queued ? Palette.accent : Palette.ink3)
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
                    .buttonStyle(.glassProminent)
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
                            .glassEffect(.regular, in: .rect(cornerRadius: 20))
                        Button {
                            Task { await send() }
                        } label: {
                            Image(systemName: sending ? "ellipsis" : "arrow.up")
                                .font(.body.weight(.bold))
                                .frame(width: 26, height: 26)
                        }
                        .buttonStyle(.glassProminent)
                        .buttonBorderShape(.circle)
                        .disabled(sending || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityLabel(sending ? "Sending" : "Send")
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
        }
    }

    private func send() async {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        sending = true
        if await store.tell(to, words) { text = "" }
        sending = false
    }
}
