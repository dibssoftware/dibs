import ActivityKit
import Foundation

// Keeps the Lock Screen's Live Activity in step with the agents while the app is open: one
// agent's For and Now and how many others work, started when one works, ended when none does.
enum LiveRunning {
    static let setting = "liveJobs"
    // Past this without a look from the app, the Lock Screen says when it last checked.
    static let staleAfter: TimeInterval = 10 * 60

    static var on: Bool { UserDefaults.standard.object(forKey: setting) as? Bool ?? true }

    // What the Lock Screen should show, or nil when no agent is at work. A job's countdown shows
    // only when the agent's Now is that job.
    static func state(_ agents: [Picture.Agent], board: PageBoard?, now: Date = .now) -> RunningAttributes.ContentState? {
        guard let (a, others) = Picture.lead(agents), let doing = a.now else { return nil }
        let job = a.nowJob.flatMap { id in board?.jobs.first { $0.id == id } }
        return RunningAttributes.ContentState(
            title: a.forText, who: doing,
            started: job?.started.map { Date(ms: $0) }, endsAt: job?.endsAt.map { Date(ms: $0) },
            more: others, waiting: 0, checked: now, plan: a.plan.map(Picture.progress))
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
