import ActivityKit
import Foundation

// Keeps the Lock Screen's running-jobs Live Activity in step with the board while the app is
// open: started when a job runs, updated when what runs changes, ended when nothing does.
enum LiveRunning {
    static let setting = "liveJobs"
    // Past this without a look from the app, the Lock Screen says when it last checked.
    static let staleAfter: TimeInterval = 10 * 60

    static var on: Bool { UserDefaults.standard.object(forKey: setting) as? Bool ?? true }

    // What the Lock Screen should show for this board, or nil for nothing running.
    static func state(_ board: PageBoard?, who: (String) -> String, now: Date = .now) -> RunningAttributes.ContentState? {
        let running = Jobs.running(board).filter { !$0.isPaused }
        guard let first = running.first else { return nil }
        return RunningAttributes.ContentState(
            title: first.title, who: who(first.who),
            started: first.started.map { Date(ms: $0) }, endsAt: first.endsAt.map { Date(ms: $0) },
            more: running.count - 1, waiting: Jobs.waiting(board).count, checked: now)
    }

    static func sync(_ state: RunningAttributes.ContentState?, mac: String) async {
        let current = ActivityKit.Activity<RunningAttributes>.activities
        guard on, ActivityAuthorizationInfo().areActivitiesEnabled, let state else {
            for a in current { await a.end(nil, dismissalPolicy: .immediate) }
            return
        }
        let content = ActivityContent(state: state, staleDate: state.checked.addingTimeInterval(staleAfter))
        if let a = current.first(where: { $0.attributes.mac == mac }) {
            // Only what changed, or a fresh "checked" every couple of minutes: each update wakes the Lock Screen.
            var was = a.content.state
            was.checked = state.checked
            if was != state || state.checked.timeIntervalSince(a.content.state.checked) > 120 { await a.update(content) }
            for other in current where other.id != a.id { await other.end(nil, dismissalPolicy: .immediate) }
        } else {
            for a in current { await a.end(nil, dismissalPolicy: .immediate) }
            _ = try? ActivityKit.Activity.request(attributes: RunningAttributes(mac: mac), content: content, pushType: nil)
        }
    }
}
