import ActivityKit
import SwiftUI
import WidgetKit

@main
struct DibsWidgets: WidgetBundle {
    init() { RunningInk.register() }

    var body: some Widget { RunningLive() }
}

// Which agent is at work and on what, on the Lock Screen and in the Dynamic Island.
struct RunningLive: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RunningAttributes.self) { context in
            RunningLock(mac: context.attributes.mac, state: context.state, stale: context.isStale)
                .activityBackgroundTint(nil)
        } dynamicIsland: { context in
            let s = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    RunningMark(size: 26).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    RunningClock(state: s).font(.system(size: 20, weight: .bold).monospacedDigit()).frame(maxWidth: 80, alignment: .trailing)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(s.title).font(RunningInk.face(16, .headline, .semibold)).lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(s.who).font(RunningInk.face(13, .subheadline)).foregroundStyle(.secondary).lineLimit(1)
                        RunningBarView(state: s)
                        if let more = RunningOthers.line(s) { Text(more).font(RunningInk.face(12, .caption)).foregroundStyle(.secondary) }
                    }
                }
            } compactLeading: {
                Image(systemName: "ticket.fill").foregroundStyle(RunningInk.ticket)
            } compactTrailing: {
                RunningClock(state: s).font(.system(size: 15, weight: .semibold).monospacedDigit()).foregroundStyle(RunningInk.working).frame(maxWidth: 52)
            } minimal: {
                Image(systemName: "ticket.fill").foregroundStyle(RunningInk.ticket)
            }
            .keylineTint(RunningInk.working)
        }
    }
}

#if DEBUG
private extension RunningAttributes.ContentState {
    static let known = Self(title: "Ship build 214 to the App Store", who: "Archive build 214 for TestFlight",
                            started: .now.addingTimeInterval(-300), endsAt: .now.addingTimeInterval(240), more: 2, waiting: 0, checked: .now)
    static let open = Self(title: "Poker hand tracker", who: "Parsing GG Poker hand histories", started: nil, endsAt: nil, more: 0, waiting: 0, checked: .now, plan: "3 of 5")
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
