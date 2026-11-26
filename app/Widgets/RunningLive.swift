import ActivityKit
import SwiftUI
import WidgetKit

@main
struct DibsWidgets: WidgetBundle {
    var body: some Widget { RunningLive() }
}

// What's running on the Mac, on the Lock Screen and in the Dynamic Island.
struct RunningLive: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RunningAttributes.self) { context in
            LockView(mac: context.attributes.mac, state: context.state, stale: context.isStale)
                .activityBackgroundTint(nil)
        } dynamicIsland: { context in
            let s = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: "gearshape.2.fill").foregroundStyle(Ink.working).font(.title3)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Clock(state: s).font(.title3.monospacedDigit().weight(.semibold)).frame(maxWidth: 80, alignment: .trailing)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(s.title).font(.headline).lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(s.who).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                        Bar(state: s)
                        if let more = Others.line(s) { Text(more).font(.caption).foregroundStyle(.secondary) }
                    }
                }
            } compactLeading: {
                Image(systemName: "gearshape.2.fill").foregroundStyle(Ink.working)
            } compactTrailing: {
                Clock(state: s).monospacedDigit().frame(maxWidth: 52)
            } minimal: {
                Image(systemName: "gearshape.2.fill").foregroundStyle(Ink.working)
            }
            .keylineTint(Ink.working)
        }
    }
}

private enum Ink {
    static let working = Color(red: 0.13, green: 0.83, blue: 0.48)
}

private struct LockView: View {
    let mac: String
    let state: RunningAttributes.ContentState
    let stale: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Label(mac, systemImage: "gearshape.2.fill")
                    .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                Spacer()
                Clock(state: state).font(.title3.monospacedDigit().weight(.semibold))
            }
            Text(state.title).font(.headline).lineLimit(2)
            Text(state.who).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
            Bar(state: state)
            if stale {
                Text("Last checked \(state.checked.formatted(date: .omitted, time: .shortened)). Open dibs to see where it is.")
                    .font(.caption).foregroundStyle(.secondary)
            } else if let more = Others.line(state) {
                Text(more).font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(16)
    }
}

// Time left when dibs knows when it ends; otherwise how long it's been running.
private struct Clock: View {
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

private struct Bar: View {
    let state: RunningAttributes.ContentState

    var body: some View {
        if let start = state.started, let end = state.endsAt, end > start {
            ProgressView(timerInterval: start ... end, countsDown: false) { EmptyView() } currentValueLabel: { EmptyView() }
                .tint(Ink.working)
        }
    }
}

private enum Others {
    // "2 more running, 1 waiting".
    static func line(_ s: RunningAttributes.ContentState) -> String? {
        var parts: [String] = []
        if s.more > 0 { parts.append("\(s.more) more running") }
        if s.waiting > 0 { parts.append("\(s.waiting) waiting") }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
    }
}

#if DEBUG
private extension RunningAttributes.ContentState {
    static let known = Self(title: "Archive build 214 for TestFlight", who: "Ship build 214 to the App Store",
                            started: .now.addingTimeInterval(-300), endsAt: .now.addingTimeInterval(240), more: 2, waiting: 1, checked: .now)
    static let open = Self(title: "Tests: npm test", who: "Safari login fix", started: .now.addingTimeInterval(-95), endsAt: nil, more: 0, waiting: 0, checked: .now)
}

#Preview("Lock Screen", as: .content, using: RunningAttributes(mac: "Jordan's Mac mini")) {
    RunningLive()
} contentStates: {
    RunningAttributes.ContentState.known
    RunningAttributes.ContentState.open
}

#Preview("Island", as: .dynamicIsland(.expanded), using: RunningAttributes(mac: "Jordan's Mac mini")) {
    RunningLive()
} contentStates: {
    RunningAttributes.ContentState.known
}

#Preview("Compact", as: .dynamicIsland(.compact), using: RunningAttributes(mac: "Jordan's Mac mini")) {
    RunningLive()
} contentStates: {
    RunningAttributes.ContentState.known
}
#endif
