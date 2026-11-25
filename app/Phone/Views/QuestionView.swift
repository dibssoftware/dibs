import SwiftUI

// One question an agent is waiting on: its options as big buttons, or the person's own words.
struct QuestionView: View {
    @Environment(PhoneStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let id: String
    // The choice tapped on the notification, shown first; sending it still takes Face ID.
    var pick: String?
    @State private var words = ""
    @State private var sending: String?
    @FocusState private var typing: Bool

    private var q: Question? { store.question(id) }

    var body: some View {
        ScrollView {
            if let q {
                VStack(alignment: .leading, spacing: 18) {
                    header(q)
                    if q.state != .open {
                        Text(closed(q)).font(Typeface.callout).foregroundStyle(Palette.ink2)
                    } else if let line = store.talkLine {
                        Text(line).font(Typeface.callout).foregroundStyle(Palette.ink2)
                    } else {
                        options(q)
                        ownWords(q)
                        Button("Not now") { Task { await go(q, nil) } }
                            .font(Typeface.callout)
                            .foregroundStyle(Palette.ink2)
                            .disabled(sending != nil)
                    }
                }
                .padding(20)
            } else {
                Text("This question isn't open anymore.")
                    .font(Typeface.callout).foregroundStyle(Palette.ink2).padding(20)
            }
        }
        .background(Palette.canvas)
        .navigationTitle(q.map(asker) ?? "Question")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func asker(_ q: Question) -> String {
        let who = q.agent ?? q.who
        return store.thread(who).map(store.name(of:)) ?? who
    }

    @ViewBuilder
    private func header(_ q: Question) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("\(asker(q)) asks").font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
            Text(q.text).font(Typeface.question).foregroundStyle(Palette.ink).textSelection(.enabled)
            if let cantUndo = q.cantUndo, !cantUndo.isEmpty {
                Text("Can't be undone: \(cantUndo)").font(Typeface.callout).foregroundStyle(Palette.accent)
            }
            if let rec = q.recommend {
                Text("It would pick \(rec)\(q.why.map { ": \($0)" } ?? ".")").font(Typeface.callout).foregroundStyle(Palette.ink2)
            }
        }
    }

    @ViewBuilder
    private func options(_ q: Question) -> some View {
        VStack(spacing: 10) {
            ForEach(q.options ?? [], id: \.self) { o in
                if o == (pick ?? q.recommend) {
                    option(q, o).buttonStyle(.glassProminent)
                } else {
                    option(q, o).buttonStyle(.glass)
                }
            }
        }
    }

    private func option(_ q: Question, _ o: String) -> some View {
        Button {
            Task { await go(q, o) }
        } label: {
            HStack {
                Text(o).font(Typeface.headline).multilineTextAlignment(.leading)
                Spacer(minLength: 8)
                if sending == o { ProgressView() }
            }
            .frame(maxWidth: .infinity, minHeight: 34, alignment: .leading)
        }
        .disabled(sending != nil)
    }

    @ViewBuilder
    private func ownWords(_ q: Question) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField(q.options?.isEmpty == false ? "Or say something else" : "Your answer", text: $words, axis: .vertical)
                .font(Typeface.body)
                .lineLimit(2 ... 6)
                .focused($typing)
                .padding(12)
                .background(Palette.surface, in: .rect(cornerRadius: 14))
            if !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Button("Send answer") { Task { await go(q, words.trimmingCharacters(in: .whitespacesAndNewlines)) } }
                    .buttonStyle(.glassProminent)
                    .disabled(sending != nil)
            }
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

    // An answer, or nil to let the question go for now.
    private func go(_ q: Question, _ answer: String?) async {
        sending = answer ?? ""
        let ok = if let answer { await store.answer(q, answer) } else { await store.dismiss(q) }
        sending = nil
        if ok { dismiss() }
    }
}
