import SwiftUI

// A poll (4.4): a two-way question, so the agent goes ahead without the person; never in the
// Inbox, never red. Full-width options with their counts and bars from the start, the person's
// pick checked and tinted. Voting goes through Face ID and can change until it closes.
struct PollCard: View {
    @Environment(PhoneStore.self) private var store
    let poll: Poll
    // The agent that asked, which decides when it closes.
    let asker: String
    var fallbackQuestion: String = ""
    @State private var picked: Set<String> = []
    @State private var changing = false
    @State private var sending = false
    @State private var voted = 0

    private var mine: [String] { poll.mine }
    private var canVote: Bool { !poll.closed && store.canTalk && (mine.isEmpty || changing) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(poll.question ?? fallbackQuestion).font(Typeface.headline).foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Text(subtitle).font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
            VStack(spacing: 6) {
                ForEach(poll.options, id: \.self) { o in option(o) }
            }
            HStack {
                Text(poll.closed ? closedLine : "\(poll.total) vote\(poll.total == 1 ? "" : "s")")
                    .font(Typeface.footnote).foregroundStyle(Palette.ink2)
                Spacer()
                if poll.multi && canVote && !picked.isEmpty {
                    Button(sending ? "Voting" : "Vote") { Task { await vote(Array(picked)) } }
                        .buttonStyle(.dibsPrimary).disabled(sending)
                } else if !poll.closed && !mine.isEmpty && !changing && store.canTalk {
                    Button("Change vote") { changing = true; picked = Set(mine) }
                        .font(Typeface.footnote.weight(.semibold)).buttonStyle(.plain).foregroundStyle(Palette.ink)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: 340, alignment: .leading)
        .card(radius: 16)
        .sensoryFeedback(.success, trigger: voted)
        .accessibilityElement(children: .contain)
    }

    // "Pick one · closes in 40 min, then Move the sessions table decides".
    private var subtitle: String {
        var parts = [poll.multi ? "Pick any" : "Pick one"]
        if !poll.closed, let end = poll.closesAt.map({ Date(ms: $0) }), end > .now {
            parts.append("closes in \(Span.of(end.timeIntervalSinceNow)), then \(poll.decides ?? store.known(asker)) decides")
        } else if !poll.closed {
            parts.append("\(poll.decides ?? store.known(asker)) decides")
        }
        return parts.joined(separator: " · ")
    }

    private var closedLine: String {
        poll.winner.map { "Closed. Went with \($0)." } ?? "Closed."
    }

    private func option(_ o: String) -> some View {
        let n = poll.count(o)
        let share = poll.total > 0 ? Double(n) / Double(poll.total) : 0
        let chosen = mine.contains(o) && !changing || picked.contains(o)
        let winner = poll.closed && poll.winner == o
        return Button {
            guard canVote else { return }
            if poll.multi { if picked.contains(o) { picked.remove(o) } else { picked.insert(o) } } else { Task { await vote([o]) } }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: chosen ? (poll.multi ? "checkmark.square.fill" : "checkmark.circle.fill") : (poll.multi ? "square" : "circle"))
                    .foregroundStyle(chosen ? Palette.ink : Palette.ink3)
                Text(o).font(winner ? Typeface.callout.weight(.bold) : Typeface.callout).foregroundStyle(Palette.ink)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 8)
                Voters(names: (poll.votes[o] ?? []).filter { $0 != "person" }.map { store.known($0) })
                Text("\(n)").font(Typeface.footnote.weight(.semibold).monospacedDigit()).foregroundStyle(Palette.ink2)
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            // The bar: the row's own shape, scaled to this option's share of the votes.
            .background(alignment: .leading) {
                Rectangle()
                    .fill(chosen ? Palette.ink.opacity(0.12) : Palette.sunken)
                    .scaleEffect(x: share, y: 1, anchor: .leading)
                    .clipShape(.rect(cornerRadius: 10, style: .continuous))
            }
            .background(Palette.sunken.opacity(0.45), in: .rect(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(chosen ? Palette.ink.opacity(0.5) : Palette.hairline))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!canVote || sending)
        .accessibilityLabel("\(o), \(n) vote\(n == 1 ? "" : "s")\(chosen ? ", your pick" : "")")
    }

    private func vote(_ options: [String]) async {
        sending = true
        if await store.vote(poll, options) {
            voted += 1
            changing = false
            picked = []
        }
        sending = false
    }
}

// The agents who voted for an option, as small tiles.
private struct Voters: View {
    let names: [String]

    var body: some View {
        HStack(spacing: -5) {
            ForEach(Array(names.prefix(3).enumerated()), id: \.offset) { _, n in
                Tile(text: n, size: 18)
                    .overlay(RoundedRectangle(cornerRadius: 5.4, style: .continuous).strokeBorder(Palette.surface, lineWidth: 1.5))
            }
        }
        .accessibilityLabel(names.joined(separator: ", "))
    }
}
