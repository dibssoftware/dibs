#if DEBUG
import SwiftUI

// DIBS_DEMO_OPEN=live: the running-jobs Live Activity as the Lock Screen and the Dynamic Island
// show it, drawn in the app so a screenshot can check it (the simulator's Lock Screen can't be shot).
struct LivePreview: View {
    private let known = RunningAttributes.ContentState(
        title: "Archive build 214 for TestFlight", who: "Ship build 214 to the App Store",
        started: .now.addingTimeInterval(-300), endsAt: .now.addingTimeInterval(232), more: 2, waiting: 1, checked: .now)
    private let open = RunningAttributes.ContentState(
        title: "Tests: npm test", who: "Safari login fix", started: .now.addingTimeInterval(-95), endsAt: nil, more: 0, waiting: 0, checked: .now)
    private let stale = RunningAttributes.ContentState(
        title: "Screenshots for the checkout redesign", who: "Split the sessions table for v3",
        started: .now.addingTimeInterval(-1500), endsAt: .now.addingTimeInterval(-60), more: 0, waiting: 2, checked: .now.addingTimeInterval(-900))

    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                Text("9:41").font(.system(size: 76, weight: .semibold, design: .rounded)).foregroundStyle(.white).padding(.top, 30)
                lock(known, stale: false)
                lock(open, stale: false)
                lock(stale, stale: true)
                compact(known)
                expanded(known)
            }
            .padding(.horizontal, 14).padding(.bottom, 40)
        }
        .background(LinearGradient(colors: [Color(red: 0.16, green: 0.2, blue: 0.32), Color(red: 0.42, green: 0.27, blue: 0.3)], startPoint: .top, endPoint: .bottom).ignoresSafeArea())
        .environment(\.colorScheme, .dark)
    }

    private func lock(_ s: RunningAttributes.ContentState, stale: Bool) -> some View {
        RunningLock(mac: "Studio Mac", state: s, stale: stale)
            .background(.ultraThinMaterial, in: .rect(cornerRadius: 24, style: .continuous))
    }

    private func compact(_ s: RunningAttributes.ContentState) -> some View {
        HStack {
            Image(systemName: "ticket.fill").foregroundStyle(RunningInk.ticket)
            Spacer()
            RunningClock(state: s).font(.system(size: 15, weight: .semibold).monospacedDigit()).foregroundStyle(RunningInk.working).frame(maxWidth: 52)
        }
        .padding(.horizontal, 14).frame(width: 250, height: 37)
        .background(.black, in: Capsule())
    }

    private func expanded(_ s: RunningAttributes.ContentState) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                RunningMark(size: 26)
                Text(s.title).font(RunningInk.face(16, .headline, .semibold)).lineLimit(1).foregroundStyle(.white)
                Spacer()
                RunningClock(state: s).font(.system(size: 20, weight: .bold).monospacedDigit()).foregroundStyle(.white)
            }
            Text(s.who).font(RunningInk.face(13, .subheadline)).foregroundStyle(.secondary).lineLimit(1)
            RunningBarView(state: s)
            if let more = RunningOthers.line(s) { Text(more).font(RunningInk.face(12, .caption)).foregroundStyle(.secondary) }
        }
        .padding(18)
        .background(.black, in: .rect(cornerRadius: 44, style: .continuous))
    }
}
#endif
