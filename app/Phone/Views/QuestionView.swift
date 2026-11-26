import SwiftUI

// A question an agent is waiting on, as a dibs ticket: who asks and what, then, below the
// tear line, the answers. On Needs you it answers in one tap (and Face ID); the full
// screen adds the person's own words.
struct QuestionCard: View {
    @Environment(PhoneStore.self) private var store
    let q: Question
    // The Needs you list: the question kept to a few lines, a link to the full screen.
    var compact = false
    // The answer a notification's button chose: shown first and filled in, still waiting for Face ID.
    var pick: String? = nil
    @State private var sending: String?
    @State private var answered = 0
    @State private var failed = 0
    @State private var tear: CGFloat = 0

    private var who: Inbox.Who { store.who(q.agent ?? q.who) }
    // The answer a notification chose, else the recommended one, first: one tap for the usual case.
    private var first: String? { pick ?? q.recommend }
    private var options: [String] {
        let all = q.options ?? []
        return all.filter { $0 == first } + all.filter { $0 != first }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            top
                .padding(.horizontal, 18)
                .padding(.top, 16)
                .padding(.bottom, 16)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { tear = $0 }
            Perforation().padding(.horizontal, 14)
            bottom
                .padding(.horizontal, 14)
                .padding(.top, 14)
                .padding(.bottom, 14)
        }
        // The page's ticket (.ticket-wrap): the notched card with a hairline edge and a soft drop shadow.
        .background {
            TicketShape(notchY: tear + 1.5).fill(Palette.surface)
                .overlay(TicketShape(notchY: tear + 1.5).stroke(Palette.hairline, lineWidth: 1))
                .shadow(color: .black.opacity(0.06), radius: 1, y: 1)
                .shadow(color: .black.opacity(0.06), radius: 10, y: 8)
        }
        .sensoryFeedback(.success, trigger: answered)
        .sensoryFeedback(.error, trigger: failed)
    }

    private var top: some View {
        VStack(alignment: .leading, spacing: 10) {
            HeadLine {
                AgentName(who: who)
            } trail: {
                Text(q.askedDate, format: .relative(presentation: .named))
                    .font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
            if q.waiting {
                Label("Stopped until you answer", systemImage: "hand.raised.fill")
                    .font(Typeface.label).tracking(0.4).textCase(.uppercase)
                    .foregroundStyle(Palette.accent)
            }
            Text(q.text)
                .font(Typeface.question)
                .foregroundStyle(Palette.ink)
                .lineLimit(compact ? 6 : nil)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            if let needs = q.needsYou, !needs.isEmpty {
                onlyYou(needs)
            } else if let cantUndo = q.cantUndo, !cantUndo.isEmpty {
                Text("Can't be undone: \(cantUndo)")
                    .font(Typeface.callout).foregroundStyle(Palette.accent)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !q.purpose.isEmpty {
                Text(q.purpose)
                    .font(Typeface.callout).foregroundStyle(Palette.ink2)
                    .lineLimit(compact ? 3 : nil)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    @ViewBuilder private var ownWords: some View {
        if compact {
            NavigationLink(value: Route.question(q.id)) {
                Text(options.isEmpty ? "Answer" : "Answer in your own words")
                    .font(Typeface.callout.weight(.semibold))
                    .multilineTextAlignment(.leading)
            }
        }
    }

    private var notNow: some View {
        Button("Not now") { Task { await go(nil) } }
            .font(Typeface.callout)
            .foregroundStyle(Palette.ink2)
            .disabled(sending != nil)
    }

    // What only the person can do (dibs question --needs-you): the loudest thing on the card.
    private func onlyYou(_ needs: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Only you can").font(Typeface.label).tracking(0.6).textCase(.uppercase).foregroundStyle(Palette.accent)
            Text(needs.prefix(1).uppercased() + needs.dropFirst())
                .font(Typeface.headline).foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.accentWash, in: .rect(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var bottom: some View {
        if let line = store.talkLine {
            // A phone that can't answer still sees the choices. Why it can't is said once, at the
            // top of Needs you (LevelLine); a card that stands alone says it too.
            VStack(alignment: .leading, spacing: 6) {
                if !options.isEmpty {
                    Text(options.joined(separator: "  /  ")).font(Typeface.callout).foregroundStyle(Palette.ink2)
                }
                if !compact { Text(line).font(Typeface.footnote).foregroundStyle(Palette.ink3) }
            }
            .padding(.horizontal, 4)
        } else {
            VStack(spacing: 8) {
                GlassEffectContainer(spacing: 8) {
                    VStack(spacing: 8) {
                        ForEach(options, id: \.self) { o in option(o) }
                    }
                }
                // Side by side, or one over the other once the text is too big for both on a line.
                ViewThatFits(in: .horizontal) {
                    HStack { ownWords.fixedSize(); Spacer(); notNow.fixedSize() }
                    VStack(alignment: .leading, spacing: 12) { ownWords; notNow }.frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.horizontal, 6)
                .padding(.top, 4)
                .frame(minHeight: 44)
            }
        }
    }

    @ViewBuilder
    private func option(_ o: String) -> some View {
        let rec = o == q.recommend
        let lead = o == first
        let b = Button { Task { await go(o) } } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(o).font(Typeface.headline).multilineTextAlignment(.leading)
                    if rec { Text("Recommended").font(Typeface.footnote).opacity(0.8) }
                }
                Spacer(minLength: 8)
                if sending == o { ProgressView() }
            }
            .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
            .padding(.vertical, 4)
            .padding(.horizontal, 4)
        }
        .disabled(sending != nil)
        .accessibilityLabel(rec ? "\(o), recommended" : o)
        if lead { b.buttonStyle(.dibsPrimary) } else { b.buttonStyle(.dibs) }
    }

    // An answer, or nil to let the question go for now.
    private func go(_ answer: String?) async {
        sending = answer ?? ""
        let ok = if let answer { await store.answer(q, answer) } else { await store.dismiss(q) }
        sending = nil
        if ok { answered += 1 } else { failed += 1 }
    }
}

// One question on its own screen: the ticket in full, and a box for the person's own words.
struct QuestionView: View {
    @Environment(PhoneStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let id: String
    var pick: String? = nil
    @State private var words = ""
    @State private var sending = false
    @State private var sent = 0
    @FocusState private var typing: Bool

    private var q: Question? { store.question(id) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let q, q.state == .open {
                    QuestionCard(q: q, pick: pick)
                    if store.canTalk { ownWords(q) }
                } else if let q {
                    Text(closed(q)).font(Typeface.headline).foregroundStyle(Palette.ink2)
                } else {
                    Text("This question isn't open anymore.").font(Typeface.headline).foregroundStyle(Palette.ink2)
                }
            }
            .padding(16)
        }
        .scrollDismissesKeyboard(.interactively)
        .backdrop()
        .navigationTitle("Question")
        .navigationBarTitleDisplayMode(.inline)
        // Answered from here or anywhere else: back to the list.
        .onChange(of: q?.state) { _, state in if state != nil && state != .open { dismiss() } }
        .sensoryFeedback(.success, trigger: sent)
    }

    private func ownWords(_ q: Question) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(q.options?.isEmpty == false ? "Or answer in your own words" : "Your answer")
                .font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
            TextField("It reaches \(store.who(q.agent ?? q.who).name) as your words", text: $words, axis: .vertical)
                .font(Typeface.body)
                .lineLimit(3 ... 8)
                .focused($typing)
                .padding(14)
                .card()
            Button {
                Task {
                    sending = true
                    if await store.answer(q, words.trimmingCharacters(in: .whitespacesAndNewlines)) { sent += 1 }
                    sending = false
                }
            } label: {
                Text(sending ? "Sending" : "Send answer").font(Typeface.headline).frame(maxWidth: .infinity, minHeight: 36)
            }
            .buttonStyle(.dibsPrimary)
            .disabled(sending || words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }

    private func closed(_ q: Question) -> String {
        switch q.state {
        case .answered: "Answered\(q.answer.map { ": \($0)" } ?? ".")"
        case .dismissed: "You let this one go."
        case .decided: "It decided this itself\(q.answer.map { ": \($0)" } ?? ".")"
        default: "Closed without an answer."
        }
    }
}
