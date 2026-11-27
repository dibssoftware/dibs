import SwiftUI

// The hold on new jobs (dibs halt): what's on, and starting or lifting one. Both tell every
// running agent, so both go through Face ID, as a message does.
struct MacHold: View {
    @Environment(PhoneStore.self) private var store
    @State private var starting = false
    @State private var busy = false

    var body: some View {
        MacHeader(title: "Hold")
        // The Mac's own hold (short on memory, say) reads apart from a person's: it lifts by itself.
        if let hold = store.board?.hold, store.board?.halt == nil {
            Banner(kind: .hold, text: "New jobs are waiting: \(hold)")
        }
        if let h = store.board?.halt {
            Banner(kind: .hold, text: Jobs.haltLine(h), detail: detail(h))
            if store.level.canTalk {
                Button {
                    busy = true
                    Task {
                        _ = await store.liftHalt()
                        busy = false
                    }
                } label: {
                    Label("Lift the hold", systemImage: "faceid").font(Typeface.callout.weight(.semibold)).frame(maxWidth: .infinity)
                }
                .buttonStyle(.dibsPrimary)
                .disabled(busy)
                .accessibilityHint("Asks for Face ID. Waiting jobs start as their turn comes.")
            } else {
                DoOnMac(text: "This phone can read but not reply, so it can't lift the hold.", command: store.level.limitCommand)
            }
        } else {
            MacCard {
                Text("New jobs start as their turn comes.").font(Typeface.callout).foregroundStyle(Palette.ink)
                MacNote("A hold stops new ones from starting while you fix something. Running jobs go on, and every agent is told.")
                if store.level.canTalk {
                    Button { starting = true } label: {
                        Label("Hold new jobs", systemImage: "pause.circle").font(Typeface.callout.weight(.semibold))
                    }
                    .buttonStyle(.dibs)
                    .foregroundStyle(Palette.ink)
                } else {
                    DoOnMac(text: "This phone can read but not reply, so it can't hold jobs.", command: store.level.limitCommand)
                }
            }
            .sheet(isPresented: $starting) { MacHoldSheet() }
        }
    }

    private func detail(_ h: PageBoard.Halt) -> String {
        let who = h.by.map { $0.hasPrefix("the person") ? "you" : $0 } ?? "you"
        return "Set by \(who)" + (h.reason.map { ": \($0)" } ?? "") + ". Running jobs go on."
    }
}

private struct MacHoldSheet: View {
    @Environment(PhoneStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var span: MacInfo.HoldFor = .half
    @State private var reason = ""
    @State private var busy = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    VStack(spacing: 0) {
                        ForEach(MacInfo.HoldFor.allCases) { s in
                            if s != .ten { MacRule().padding(.leading, 16) }
                            Button { span = s } label: {
                                HStack {
                                    Text(s.title).font(Typeface.body).foregroundStyle(Palette.ink)
                                    Spacer()
                                    if span == s { Image(systemName: "checkmark").foregroundStyle(Palette.accent) }
                                }
                                .padding(.horizontal, 16).padding(.vertical, 13)
                                .contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(span == s ? .isSelected : [])
                        }
                    }
                    .card()

                    VStack(alignment: .leading, spacing: 6) {
                        TextField(span == .lifted ? "Why (needed)" : "Why (optional)", text: $reason, axis: .vertical)
                            .font(Typeface.body)
                            .lineLimit(1 ... 4)
                            .padding(14)
                            .card()
                        MacNote("Every running agent gets this, in your words.").padding(.horizontal, 4)
                    }

                    Button {
                        busy = true
                        Task {
                            if await store.halt(for: span.span, reason: reason.trimmingCharacters(in: .whitespacesAndNewlines)) { dismiss() }
                            busy = false
                        }
                    } label: {
                        Label("Hold new jobs", systemImage: "faceid").font(Typeface.body.weight(.semibold)).frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.dibsPrimary)
                    .disabled(busy || !MacInfo.canHold(span, reason: reason))
                    .accessibilityHint("Asks for Face ID")
                }
                .padding(16)
            }
            .backdrop()
            .navigationTitle("Hold new jobs")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}
