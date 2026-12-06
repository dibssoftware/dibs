import SwiftUI

// A question an agent is waiting on, as a dibs ticket: who asks and what, anything it sent to
// decide by, then, below the tear line, the answers as actions, the recommended one first and
// filled. Lives in the conversation and on its own screen; the Inbox lists it as a compact row.
struct QuestionCard: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav
    @Environment(\.openAttachment) private var openAttachment
    let q: Question
    // In the conversation: the question kept to a few lines, a link to the full screen.
    var compact = false
    // What the agent sent with it to decide by: the screenshot to approve, the release notes.
    var attachments: [Attachment] = []
    // The answer a notification's button chose: shown first and filled in, still waiting for Face ID.
    var pick: String? = nil
    @State private var sending: String?
    @State private var answered = 0
    @State private var failed = 0
    @State private var tear: CGFloat = 0
    @State private var closing = false
    // Picking an answer other than the recommended one offers to say why first.
    @State private var asking: String?
    @State private var why = ""

    private var who: String { store.known(q.agent ?? q.who) }
    // The answer a notification chose, else the recommended one, first: one tap for the usual case.
    private var first: String? { pick ?? q.recommend }
    private var options: [String] {
        let all = Inbox.answers(q)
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
        .frame(maxWidth: 560, alignment: .leading)
        .sensoryFeedback(.success, trigger: answered)
        .sensoryFeedback(.error, trigger: failed)
        .confirmationDialog("Close without answering?", isPresented: $closing, titleVisibility: .visible) {
            Button("Close without answering", role: .destructive) { Task { await go(nil) } }
        } message: {
            Text("\(who) won't get an answer.")
        }
        .alert("Tell it why", isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } })) {
            TextField("Optional", text: $why)
            Button("Send") { if let o = asking { Task { await go(o, why: why) } } }
            Button("Cancel", role: .cancel) { why = "" }
        } message: {
            Text("You picked \(asking ?? ""), not what \(who) recommended.")
        }
        // ⌘Return on a question's own screen: the recommended answer (Face ID still asks).
        .onChange(of: nav.pressed) { _, p in
            guard !compact, p?.key == .send, case .question(let id)? = nav.inboxPath.last, id == q.id, let f = first, sending == nil else { return }
            Task { await go(f) }
        }
    }

    private var top: some View {
        VStack(alignment: .leading, spacing: 10) {
            HeadLine {
                Text(who).font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2).lineLimit(1)
            } trail: {
                Text(q.askedDate, format: .relative(presentation: .named))
                    .font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
            if q.waiting {
                Label("Stopped until you answer", systemImage: "hand.raised.fill")
                    .font(Typeface.label).tracking(0.4).textCase(.uppercase)
                    .foregroundStyle(Palette.accent)
            }
            if compact {
                // Cut short, the question it asks still shows whole above its answers (w2).
                let parts = Ask.split(q.text)
                if !parts.context.isEmpty {
                    Text(parts.context)
                        .font(Typeface.callout).foregroundStyle(Palette.ink2)
                        .lineLimit(4)
                }
                Text(parts.ask)
                    .font(Typeface.question)
                    .foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(q.text)
                    .font(Typeface.question)
                    .foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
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
            if !attachments.isEmpty {
                let pictures = attachments.filter(\.visual)
                if !pictures.isEmpty { PictureGrid(items: pictures, open: openAttachment) }
                ForEach(attachments.filter { !$0.visual }) { a in AttachmentCard(attachment: a) }
            }
        }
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
            // A phone that can't answer still sees the choices.
            VStack(alignment: .leading, spacing: 6) {
                if !options.isEmpty {
                    Text(options.joined(separator: "  /  ")).font(Typeface.callout).foregroundStyle(Palette.ink2)
                }
                if !compact { DoOnMac(text: line, command: store.level.limitCommand) }
            }
            .padding(.horizontal, 4)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                GlassEffectContainer(spacing: 8) {
                    VStack(spacing: 8) {
                        ForEach(options, id: \.self) { o in option(o) }
                    }
                }
                if compact {
                    NavigationLink(value: Route.question(q.id)) {
                        Text(options.isEmpty ? "Answer" : "Write an answer").font(Typeface.callout.weight(.semibold))
                    }
                    .padding(.horizontal, 6).frame(minHeight: 40)
                } else {
                    Button("Close without answering") { closing = true }
                        .font(Typeface.callout)
                        .foregroundStyle(Palette.ink2)
                        .disabled(sending != nil)
                        .padding(.horizontal, 6).frame(minHeight: 40)
                }
            }
        }
    }

    @ViewBuilder
    private func option(_ o: String) -> some View {
        let rec = o == q.recommend
        let lead = o == first
        let b = Button {
            // Not what the agent recommended: say why first, if the person wants to.
            if !compact, q.recommend != nil, !rec { why = ""; asking = o } else { Task { await go(o) } }
        } label: {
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

    // An answer (and why, if the person said), or nil to close it without one.
    private func go(_ answer: String?, why: String = "") async {
        sending = answer ?? ""
        var ok = if let answer { await store.answer(q, answer) } else { await store.dismiss(q) }
        let reason = why.trimmingCharacters(in: .whitespacesAndNewlines)
        if ok, !reason.isEmpty { ok = await store.tell(q.agent ?? q.who, "Why I picked \(answer ?? "that"): \(reason)") }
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
    @State private var look: Preview?
    @FocusState private var typing: Bool

    private var q: Question? { store.question(id) }
    private var attachments: [Attachment] {
        guard let q else { return [] }
        return store.conversation(q.agent ?? q.who).first { $0.question?.id == id }?.attachments ?? []
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let q, q.state == .open {
                    QuestionCard(q: q, attachments: attachments, pick: pick)
                    if store.canTalk { ownWords(q) }
                } else if let q {
                    Text(closed(q)).font(Typeface.headline).foregroundStyle(Palette.ink2)
                } else {
                    Text("This question isn't open anymore.").font(Typeface.headline).foregroundStyle(Palette.ink2)
                }
            }
            .padding(16)
            .frame(maxWidth: 600, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .backdrop()
        .navigationTitle("Question")
        .navigationBarTitleDisplayMode(.inline)
        // Answered from here or anywhere else: back to the list.
        .onChange(of: q?.state) { _, state in if state != nil && state != .open { dismiss() } }
        .sensoryFeedback(.success, trigger: sent)
        .sheet(item: $look) { l in QuickLook(urls: l.urls, start: l.start).ignoresSafeArea() }
        .environment(\.openAttachment) { a in
            Task {
                do { look = Preview(urls: [try await store.fetch(a)], start: 0) } catch { store.notice = error.localizedDescription }
            }
        }
    }

    private func ownWords(_ q: Question) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(q.options?.isEmpty == false ? "Write an answer" : "Your answer")
                .font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
            TextField("Your answer", text: $words, axis: .vertical)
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
        case .dismissed: "Closed without an answer."
        case .decided: "It decided this itself\(q.answer.map { ": \($0)" } ?? ".")"
        default: "Closed without an answer."
        }
    }
}
