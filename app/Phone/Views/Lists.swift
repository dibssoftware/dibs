import SwiftUI

// Questions waiting on the person first, then notes they haven't read.
struct NeedsYouView: View {
    @Environment(PhoneStore.self) private var store

    var body: some View {
        List {
            ConnectionLine()
            if !store.waiting.isEmpty {
                Section("Questions") {
                    ForEach(store.waiting) { q in
                        NavigationLink(value: Route.question(q.id)) { QuestionRow(q: q, name: agentName(q)) }
                    }
                }
            }
            if !store.notes.isEmpty {
                Section("Notes") {
                    ForEach(store.notes) { n in
                        NavigationLink(value: Route.thread(n.thread)) { NoteRow(note: n) }
                    }
                }
            }
            if store.needsCount == 0 && store.threads != nil {
                Text("Nothing needs you.")
                    .font(Typeface.headline)
                    .foregroundStyle(Palette.ink2)
                    .listRowBackground(Color.clear)
            }
        }
        .refreshable { await store.refreshNow() }
        .navigationTitle(store.needsCount == 0 ? "Needs you" : "\(store.needsCount) need\(store.needsCount == 1 ? "s" : "") you")
        .toolbar { MacMenu() }
    }

    private func agentName(_ q: Question) -> String {
        let who = q.agent ?? q.who
        return store.thread(who).map(store.name(of:)) ?? who
    }
}

private struct QuestionRow: View {
    let q: Question
    let name: String

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline) {
                Text(name).font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
                Spacer()
                Text(q.askedDate, format: .relative(presentation: .named)).font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
            Text(q.text).font(Typeface.headline).foregroundStyle(Palette.ink).lineLimit(4)
            if q.waiting {
                Text("It's stopped until you answer.").font(Typeface.footnote).foregroundStyle(Palette.accent)
            }
        }
        .padding(.vertical, 3)
        .accessibilityElement(children: .combine)
    }
}

private struct NoteRow: View {
    let note: Inbox.Note

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline) {
                Text(note.name).font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
                Spacer()
                Text(note.message.atDate, format: .relative(presentation: .named)).font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
            Text(note.message.text).font(Typeface.callout).foregroundStyle(Palette.ink).lineLimit(3)
        }
        .padding(.vertical, 3)
        .accessibilityElement(children: .combine)
    }
}

// Every agent with a conversation, the one heard from last first.
struct AgentsView: View {
    @Environment(PhoneStore.self) private var store

    var body: some View {
        List {
            ConnectionLine()
            ForEach(store.agents) { t in
                NavigationLink(value: Route.thread(t.to)) {
                    AgentRow(thread: t.hidingRead(at: store.seen[t.to]), name: store.name(of: t))
                }
            }
            if store.agents.isEmpty && store.threads != nil {
                Text("No agent has written to you yet.")
                    .font(Typeface.headline)
                    .foregroundStyle(Palette.ink2)
                    .listRowBackground(Color.clear)
            }
        }
        .refreshable { await store.refreshNow() }
        .navigationTitle("Agents")
        .toolbar { MacMenu() }
    }
}

private struct AgentRow: View {
    let thread: AgentThread
    let name: String

    private var last: ThreadMessage? { thread.messages.last { $0.kind != "delivered" && !$0.fromDibs } }

    var body: some View {
        HStack(alignment: .top, spacing: 11) {
            Circle()
                .fill(thread.reach.hears ? Palette.working : Palette.ink3.opacity(0.5))
                .frame(width: 9, height: 9)
                .padding(.top, 7)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(name).font(Typeface.headline).foregroundStyle(Palette.ink).lineLimit(1)
                    Spacer()
                    Text(Date(ms: thread.last), format: .relative(presentation: .named)).font(Typeface.footnote).foregroundStyle(Palette.ink3)
                }
                Text(Inbox.state(of: thread)).font(Typeface.footnote).foregroundStyle(Palette.ink2)
                if let last {
                    Text(last.fromPerson ? "You: \(last.text)" : last.text)
                        .font(Typeface.callout).foregroundStyle(Palette.ink2).lineLimit(2)
                }
            }
            if thread.unread > 0 {
                Text("\(thread.unread)")
                    .font(Typeface.footnote.weight(.bold).monospacedDigit())
                    .foregroundStyle(.white)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Palette.accent, in: Capsule())
                    .padding(.top, 3)
                    .accessibilityLabel("\(thread.unread) unread")
            }
        }
        .padding(.vertical, 3)
        .accessibilityElement(children: .combine)
    }
}
