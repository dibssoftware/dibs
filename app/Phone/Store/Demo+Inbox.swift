#if DEBUG
import Foundation

// What Needs you, Agents and Jobs read on their own: an agent's progress posts and the
// board's extra facts on a waiting job (why it sits at its place) and on capped agents.
extension Demo {
    static func inboxFixture(_ path: String) -> String? {
        let now = Int(Date().timeIntervalSince1970 * 1000)
        let ago = { (m: Double) in now - Int(m * 60_000) }
        switch path {
        case "/api/posts":
            return """
            [{"at": \(ago(4)), "who": "ios-release", "task": "release-2.4", "state": "doing", "eta": \(ago(-20)), "text": "Archive is signed. Upload stopped at the App Store Connect sign-in."},
             {"at": \(ago(31)), "who": "ios-release", "task": "release-2.4", "state": "doing", "text": "Order history crash fixed: a nil image URL. Added a test that loads an order with no photo."},
             {"at": \(ago(58)), "who": "ios-release", "task": "release-2.4", "state": "doing", "text": "Build number bumped to 214. Screenshots handed to a subagent."},
             {"at": \(ago(96)), "who": "ios-release", "task": "release-2.4", "state": "doing", "text": "Starting the 2.4 release."},
             {"at": \(ago(18)), "who": "web-app", "task": "sessions-split", "state": "blocked", "text": "Migration written and tested on a copy. Waiting on you to pick how to move the old rows."}]
            """
        case "/api/board?posts=0":
            return """
            {"jobs": [
              {"id": 4818, "family": "line", "startsText": "about 3 min",
               "moves": [{"dir": "up", "amount": "1 place", "label": "quick job", "reason": "it's a short job (about 2 min)"}]},
              {"id": 4820, "family": "halt", "startsText": "unknown"}],
             "caps": [{"who": "api-server", "prio": "low", "by": "you"}]}
            """
        default: return nil
        }
    }
}
#endif
