import CoreText
import SwiftUI

// The Live Activity's views, in dibs's look: the ticket mark, the page's face, its green for
// work under way. Shared so the app can show them on a debug screen to check them.
enum RunningInk {
    static let working = Color(red: 0.13, green: 0.83, blue: 0.48)
    static let ticket = Color(red: 1, green: 0.69, blue: 0)
    static let mark = Color(red: 0.118, green: 0.11, blue: 0.102)

    static func face(_ size: CGFloat, _ style: Font.TextStyle, _ weight: Font.Weight = .regular) -> Font {
        Font.custom("Schibsted Grotesk", size: size, relativeTo: style).weight(weight)
    }

    // The widget extension is its own process: it registers the face once for itself.
    static func register() {
        guard let url = Bundle.main.url(forResource: "SchibstedGrotesk", withExtension: "woff2") else { return }
        CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
    }
}

// The dibs mark: the yellow ticket on its ink.
struct RunningMark: View {
    var size: CGFloat = 22

    var body: some View {
        Image(systemName: "ticket.fill")
            .font(.system(size: size * 0.5, weight: .bold))
            .foregroundStyle(RunningInk.ticket)
            .frame(width: size, height: size)
            .background(RunningInk.mark, in: .rect(cornerRadius: size * 0.27, style: .continuous))
            .accessibilityHidden(true)
    }
}

struct RunningLock: View {
    let mac: String
    let state: RunningAttributes.ContentState
    let stale: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 8) {
                RunningMark()
                Text(mac).font(RunningInk.face(13, .footnote, .semibold)).foregroundStyle(.secondary).lineLimit(1)
                Spacer(minLength: 8)
                RunningClock(state: state)
                    .font(.system(size: 28, weight: .bold).monospacedDigit())
                    .foregroundStyle(stale ? .secondary : .primary)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(state.title).font(RunningInk.face(17, .headline, .semibold)).lineLimit(2)
                Text(state.who).font(RunningInk.face(14, .subheadline)).foregroundStyle(.secondary).lineLimit(1)
            }
            RunningBarView(state: state)
            if stale {
                Text("Last checked \(state.checked.formatted(date: .omitted, time: .shortened)). Open dibs to see where it is.")
                    .font(RunningInk.face(12, .caption)).foregroundStyle(.secondary)
            } else if let more = RunningOthers.line(state) {
                Text(more).font(RunningInk.face(12, .caption)).foregroundStyle(.secondary)
            }
        }
        .padding(16)
    }
}

// Time left when dibs knows when it ends; otherwise how long it's been running.
struct RunningClock: View {
    let state: RunningAttributes.ContentState

    var body: some View {
        if let end = state.endsAt, end > .now {
            Text(timerInterval: Date.now ... end, countsDown: true)
        } else if let start = state.started {
            Text(start, style: .timer)
        } else {
            Text("Running")
        }
    }
}

// How far along, when dibs knows when it ends: the page's meter, in green.
struct RunningBarView: View {
    let state: RunningAttributes.ContentState

    var body: some View {
        if let start = state.started, let end = state.endsAt, end > start {
            ProgressView(timerInterval: start ... end, countsDown: false) { EmptyView() } currentValueLabel: { EmptyView() }
                .progressViewStyle(.linear)
                .tint(RunningInk.working)
        }
    }
}

enum RunningOthers {
    // "2 more running, 1 waiting".
    static func line(_ s: RunningAttributes.ContentState) -> String? {
        var parts: [String] = []
        if s.more > 0 { parts.append("\(s.more) more running") }
        if s.waiting > 0 { parts.append("\(s.waiting) waiting") }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
    }
}
