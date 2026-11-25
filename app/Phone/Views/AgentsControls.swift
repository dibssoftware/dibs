import SwiftUI

// The top of Agents: a message to every agent at once, and a hold on new jobs. Both reach
// every agent, so both take Face ID; a phone paired without talk sees why it can't.
struct AgentsControls: View {
    @Environment(PhoneStore.self) private var store
    @State private var writing = false
    @State private var holding = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            GlassEffectContainer(spacing: 8) {
                HStack(spacing: 8) {
                    button("Message everyone", "megaphone") { writing = true }
                    if store.board?.halt == nil { button("Hold new jobs", "pause.circle") { holding = true } }
                }
            }
            .disabled(!store.canTalk)
            if let line = store.talkLine {
                Text(line).font(Typeface.footnote).foregroundStyle(Palette.ink3).padding(.horizontal, 4)
            }
        }
        .sheet(isPresented: $writing) { MessageEveryoneSheet() }
        .sheet(isPresented: $holding) { HoldSheet() }
    }

    private func button(_ title: String, _ icon: String, _ go: @escaping () -> Void) -> some View {
        Button(action: go) {
            Label(title, systemImage: icon)
                .font(Typeface.callout.weight(.semibold))
                .labelStyle(TightLabel())
                .lineLimit(2)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
        }
        .buttonStyle(.glass)
        .foregroundStyle(Palette.ink)
    }
}

// One message to every agent running on the Mac, as dibs tell --all sends it.
struct MessageEveryoneSheet: View {
    @Environment(PhoneStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var sending = false
    @FocusState private var focused: Bool

    private var reached: String {
        let live = (store.threads?.threads ?? []).filter { $0.alive && $0.reach != .ended && !Chat.isDesk($0, store.threads?.desk) }
        guard !live.isEmpty else { return "No agent is running right now." }
        return live.count == 1 ? "Goes to the one agent running now." : "Goes to the \(live.count) agents running now."
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    TextField("Stop deploying until I say so", text: $text, axis: .vertical)
                        .font(Typeface.body)
                        .lineLimit(4 ... 10)
                        .focused($focused)
                        .padding(14)
                        .background(Palette.surface, in: .rect(cornerRadius: 16, style: .continuous))
                    Text(reached).font(Typeface.footnote).foregroundStyle(Palette.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 4)
                }
                .padding(16)
            }
            .background(Palette.canvas)
            .navigationTitle("Message everyone")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(sending ? "Sending" : "Send") { Task { await send() } }
                        .disabled(sending || words.isEmpty)
                }
            }
            .onAppear { focused = true }
        }
        .presentationDetents([.medium, .large])
    }

    private var words: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func send() async {
        sending = true
        let ok = await store.tellAll(words)
        sending = false
        if ok { dismiss() }
    }
}

// dibs halt from the phone: how long, and why. Until it's lifted needs a reason, as the CLI asks.
struct HoldSheet: View {
    @Environment(PhoneStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var pick = 1
    @State private var reason = ""
    @State private var sending = false

    private var span: String? { Jobs.holdSpans[pick].span }
    private var why: String { reason.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text("Running jobs go on. Nothing new starts until the hold ends, and every agent is told.")
                        .font(Typeface.callout).foregroundStyle(Palette.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                    Picker("For", selection: $pick) {
                        ForEach(Jobs.holdSpans.indices, id: \.self) { i in Text(Jobs.holdSpans[i].title).tag(i) }
                    }
                    .pickerStyle(.segmented)
                    VStack(alignment: .leading, spacing: 6) {
                        Text(span == nil ? "Why (agents see this)" : "Why, if you want to say (agents see this)")
                            .font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
                        TextField("Swapping the build machine's disk", text: $reason, axis: .vertical)
                            .font(Typeface.body)
                            .lineLimit(2 ... 5)
                            .padding(14)
                            .background(Palette.surface, in: .rect(cornerRadius: 16, style: .continuous))
                    }
                }
                .padding(16)
            }
            .background(Palette.canvas)
            .navigationTitle("Hold new jobs")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(sending ? "Holding" : "Hold") { Task { await hold() } }
                        .disabled(sending || (span == nil && why.isEmpty))
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func hold() async {
        sending = true
        let ok = await store.halt(for: span, reason: why.isEmpty ? nil : why)
        sending = false
        if ok { dismiss() }
    }
}
