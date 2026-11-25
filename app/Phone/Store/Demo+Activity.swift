#if DEBUG
import Foundation

// The Activity tab's demo: a busy day of the same agents the board shows (Demo.swift), with
// progress posts, a history and stats, so screenshots show every part filled in.
extension Demo {
    static func activityFixture(_ path: String) -> String? {
        let route = path.split(separator: "?").first.map(String.init) ?? path
        let query = URLComponents(string: path)?.queryItems ?? []
        let agent = query.first { $0.name == "agent" }?.value
        switch route {
        case "/api/posts": return activityPosts
        case "/api/history": return activityHistory(query.first { $0.name == "since" }?.value ?? "7d")
        case "/api/stats": return activityStats(agent: agent)
        default: return nil
        }
    }

    private static var activityNow: Int { Int(Date().timeIntervalSince1970 * 1000) }
    private static func minsAgo(_ m: Double) -> Int { activityNow - Int(m * 60_000) }

    private static var activityPosts: String {
        """
        [
          {"at": \(minsAgo(3)), "who": "ios-release", "task": "release-214", "state": "doing", "eta": \(minsAgo(-25)), "text": "Archive built. Uploading build 214 to TestFlight.", "project": "dibs-phone", "branch": "release/2.14"},
          {"at": \(minsAgo(38)), "who": "ios-release", "task": "release-214", "state": "doing", "eta": \(minsAgo(-25)), "text": "Version bumped, archive running.", "project": "dibs-phone", "branch": "release/2.14"},
          {"at": \(minsAgo(64)), "who": "ios-release", "task": "release-214", "state": "doing", "eta": \(minsAgo(-20)), "text": "Starting the 2.14 release: notes drafted.", "project": "dibs-phone", "branch": "release/2.14"},
          {"at": \(minsAgo(9)), "who": "web-app", "task": "checkout-redesign", "state": "doing", "eta": \(minsAgo(14)), "text": "New card form passes on Safari. Waiting for the simulator to take mobile screenshots.", "project": "web-app", "branch": "checkout-v2"},
          {"at": \(minsAgo(50)), "who": "web-app", "task": "checkout-redesign", "state": "doing", "eta": \(minsAgo(-10)), "text": "Card form rebuilt; fixing the tab order.", "project": "web-app", "branch": "checkout-v2"},
          {"at": \(minsAgo(17)), "who": "api-server", "task": "search-index", "state": "blocked", "text": "Paused by dibs for memory. Picks up when the build finishes.", "project": "api"},
          {"at": \(minsAgo(80)), "who": "api-server", "task": "search-index", "state": "doing", "eta": \(minsAgo(-30)), "text": "Rebuilding the search index with the new tokenizer.", "project": "api"},
          {"at": \(minsAgo(22)), "who": "web-app/tests#a5d81d", "label": "tests", "task": "release-suite", "state": "doing", "eta": \(minsAgo(-6)), "text": "214 of 380 tests done; 2 flaky ones retried.", "project": "web-app"},
          {"at": \(minsAgo(95)), "who": "docs", "task": "v3.2-docs", "state": "done", "text": "Docs for v3.2 written and checked. Publishing after the API ships.", "project": "docs"},
          {"at": \(minsAgo(140)), "who": "docs", "task": "v3.2-docs", "state": "doing", "eta": \(minsAgo(100)), "text": "Writing the migration guide.", "project": "docs"},
          {"at": \(minsAgo(260)), "who": "api-server", "task": "rate-limits", "state": "done", "text": "Rate limits shipped to staging; error rate flat.", "project": "api", "branch": "limits"}
        ]
        """
    }

    private static func activityHistory(_ since: String) -> String {
        """
        {"since": "\(since)", "from": \(minsAgo(since == "1d" ? 1440 : since == "7d" ? 10080 : 43200)), "until": \(activityNow),
         "lines": ["Xcode builds held everyone up: agents waited 1h 12m for it, mostly 2 PM-5 PM.",
                   "2 requests gave up waiting (exit 75) before their commands started.",
                   "The machine was busiest in the hour from Tue 3:00 PM (load average 9.4)."],
         "resources": {
           "xcode-build": {"busyMs": 18400000, "waits": 23, "waitMs": 4320000, "p50WaitMs": 95000, "p90WaitMs": 540000, "peakQueue": 4, "timeouts": 2, "mostly": [14, 3]},
           "sim": {"busyMs": 9200000, "waits": 11, "waitMs": 1260000, "p50WaitMs": 60000, "p90WaitMs": 300000, "peakQueue": 3, "timeouts": 0, "mostly": [15, 2]},
           "test": {"busyMs": 7600000, "waits": 4, "waitMs": 210000, "p50WaitMs": 40000, "p90WaitMs": 90000, "peakQueue": 2, "timeouts": 0, "mostly": null},
           "deploy": {"busyMs": 1300000, "waits": 1, "waitMs": 45000, "p50WaitMs": 45000, "p90WaitMs": 45000, "peakQueue": 1, "timeouts": 0, "mostly": null},
           "heavy": {"busyMs": 3100000, "waits": 0, "waitMs": 0, "p50WaitMs": null, "p90WaitMs": null, "peakQueue": 0, "timeouts": 0, "mostly": null}
         },
         "agents": {
           "ios-release": {"runs": 18, "holdMs": 15200000, "waitMs": 2900000, "timeouts": 1},
           "web-app": {"runs": 26, "holdMs": 11800000, "waitMs": 1900000, "timeouts": 1},
           "web-app/tests#a5d81d": {"runs": 9, "holdMs": 7400000, "waitMs": 260000, "timeouts": 0},
           "api-server": {"runs": 7, "holdMs": 4300000, "waitMs": 640000, "timeouts": 0},
           "docs": {"runs": 3, "holdMs": 1100000, "waitMs": 90000, "timeouts": 0}
         },
         "hourly": [],
         "changes": [
           {"at": \(minsAgo(19)), "kind": "override", "act": "stop", "id": 4803, "res": ["test"], "who": "web-app/tests#a5d81d", "by": "the person", "byAgent": false, "via": "iPhone", "reason": "stuck on a flaky test"},
           {"at": \(minsAgo(44)), "kind": "override", "act": "boost", "id": 4812, "res": ["xcode-build"], "who": "ios-release", "prio": "urgent", "by": "web-app", "byAgent": true, "reason": "release blocks the checkout launch"},
           {"at": \(minsAgo(130)), "kind": "override", "act": "pause", "id": 4809, "res": ["heavy"], "who": "api-server", "by": "the person", "byAgent": false}
         ],
         "events": [
           {"at": \(minsAgo(2)), "kind": "start", "id": 4815, "res": ["test"], "who": "web-app/tests#a5d81d", "ms": 42000, "code": null},
           {"at": \(minsAgo(5)), "kind": "end", "id": 4811, "res": ["xcode-build"], "who": "web-app", "ms": 251000, "code": 0, "purpose": "Build the checkout preview"},
           {"at": \(minsAgo(9)), "kind": "wait", "id": 4818, "res": ["sim"], "who": "web-app", "ms": null, "code": null},
           {"at": \(minsAgo(12)), "kind": "pause", "id": 4809, "res": ["heavy"], "who": "api-server", "why": "memory", "ms": null, "code": null},
           {"at": \(minsAgo(19)), "kind": "end", "id": 4803, "res": ["test"], "who": "web-app/tests#a5d81d", "ms": 188000, "code": 143, "purpose": "Full test suite on main"},
           {"at": \(minsAgo(26)), "kind": "timeout", "id": 4806, "res": ["xcode-build"], "who": "web-app", "ms": 480000, "code": null},
           {"at": \(minsAgo(31)), "kind": "start", "id": 4812, "res": ["xcode-build"], "who": "ios-release", "ms": 312000, "code": null},
           {"at": \(minsAgo(52)), "kind": "end", "id": 4807, "res": ["xcode-build"], "who": "ios-release", "ms": 412000, "code": 0, "purpose": "Archive build 213"},
           {"at": \(minsAgo(71)), "kind": "end", "id": 4802, "res": ["playwright"], "who": "web-app", "ms": 96000, "code": 1, "purpose": "Checkout flow in Safari"},
           {"at": \(minsAgo(130)), "kind": "end", "id": 4799, "res": ["deploy"], "who": "api-server", "ms": 96000, "code": 0, "purpose": "Deploy search to staging"},
           {"at": \(minsAgo(1500)), "kind": "end", "id": 4710, "res": ["sim"], "who": "docs", "ms": 600000, "code": null},
           {"at": \(minsAgo(1520)), "kind": "left", "id": 4708, "res": ["sim"], "who": "docs", "why": "the person stopped it", "ms": 120000, "code": null}
         ]}
        """
    }

    // The day so far, by hour: minutes of jobs running and waiting, quiet overnight.
    private static func activityGrid() -> String {
        let hour = Calendar.current.component(.hour, from: .now)
        let shape: [Double] = [0, 0, 0, 0, 0, 0, 0, 4, 18, 42, 55, 61, 38, 49, 88, 104, 92, 70, 46, 30, 22, 12, 6, 0]
        let run = shape.enumerated().map { $0.offset <= hour ? $0.element * 60_000 : 0 }
        let wait = shape.enumerated().map { $0.offset <= hour && $0.offset >= 13 && $0.offset <= 17 ? $0.element * 0.35 * 60_000 : 0 }
        let day = Int(Calendar.current.startOfDay(for: .now).timeIntervalSince1970 * 1000)
        func list(_ xs: [Double]) -> String { xs.map { String(Int($0)) }.joined(separator: ",") }
        return #"[{"day": \#(day), "run": [\#(list(run))], "wait": [\#(list(wait))]}]"#
    }

    // Each agent's row, in the order the Mac sends them (most jobs first).
    private static let activityAgents: [String] = [
        #"""
        {"who": "ios-release", "jobs": 18, "runMs": 15200000, "waitMs": 2900000, "waited": 9, "feltMedian": 140000, "p90Wait": 610000, "waitedLongerShare": 0.11,
        "runs": 18, "failed": 2, "stopped": 0, "failRate": 0.11, "gaveUp": 1, "codes": {"0": 16, "65": 2},
        "resources": [{"name": "xcode-build", "n": 14, "ms": 12100000}, {"name": "sim", "n": 4, "ms": 3100000}],
        "commands": [{"name": "xcodebuild archive -scheme dibs-phone", "n": 6, "ms": 7400000}, {"name": "xcodebuild test -scheme dibs-phone", "n": 8, "ms": 4700000}, {"name": "asc builds upload", "n": 4, "ms": 900000}],
        "heldBy": [{"label": "another build was using it", "jobs": 7, "ms": 2300000}, {"label": "memory was low", "jobs": 2, "ms": 600000}],
        "peakMem": 9126805504, "posts": 3, "tasksDone": 1, "blockedMs": 0, "blockedNow": 0, "eta": {"finished": 3, "onTime": 2, "medianLate": 600000}}
        """#,
        #"""
        {"who": "web-app", "jobs": 26, "runMs": 11800000, "waitMs": 1900000, "waited": 12, "feltMedian": 80000, "p90Wait": 420000, "waitedLongerShare": 0.08,
        "runs": 26, "failed": 4, "stopped": 1, "failRate": 0.15, "gaveUp": 1, "codes": {"0": 21, "1": 4, "143": 1},
        "resources": [{"name": "playwright", "n": 12, "ms": 5200000}, {"name": "xcode-build", "n": 8, "ms": 4100000}, {"name": "sim", "n": 6, "ms": 2500000}],
        "commands": [{"name": "npx playwright test checkout", "n": 12, "ms": 5200000}, {"name": "xcodebuild -scheme Web build", "n": 8, "ms": 4100000}],
        "heldBy": [{"label": "another build was using it", "jobs": 6, "ms": 1400000}],
        "posts": 2, "tasksDone": 0, "eta": {"finished": 0, "onTime": 0, "medianLate": null}}
        """#,
        #"""
        {"who": "web-app/tests#a5d81d", "jobs": 9, "runMs": 7400000, "waitMs": 260000, "waited": 2, "feltMedian": 40000, "p90Wait": 90000,
        "runs": 9, "failed": 1, "stopped": 1, "failRate": 0.11, "codes": {"0": 7, "1": 1, "143": 1}, "posts": 1}
        """#,
        #"""
        {"who": "api-server", "jobs": 7, "runMs": 4300000, "waitMs": 640000, "waited": 1, "feltMedian": 640000, "runs": 7, "failed": 0, "stopped": 0, "failRate": 0,
        "codes": {"0": 7}, "posts": 3, "tasksDone": 1, "blockedMs": 1020000, "blockedNow": 1}
        """#,
        #"""
        {"who": "docs", "jobs": 3, "runMs": 1100000, "waitMs": 90000, "waited": 1, "feltMedian": 90000, "runs": 3, "failed": 0, "failRate": 0, "codes": {"0": 3}, "posts": 2, "tasksDone": 1}
        """#
    ]

    private static func activityStats(agent: String?) -> String {
        let one = agent != nil
        return """
        {"since": \(minsAgo(10080)), "until": \(activityNow), "agent": \(agent.map { "\"\($0)\"" } ?? "null"),
         "totals": {"jobs": \(one ? 18 : 63), "agents": \(one ? 1 : 5), "runMs": \(one ? 15200000 : 39800000), "waitMs": \(one ? 2900000 : 5790000), "waitedLongerShare": 0.09,
                    "runs": \(one ? 18 : 63), "stopped": \(one ? 0 : 2), "failRate": \(one ? 0.11 : 0.11), "gaveUp": \(one ? 1 : 2), "posts": \(one ? 3 : 11),
                    "eta": {"finished": \(one ? 3 : 5), "onTime": \(one ? 2 : 3), "medianLate": 600000},
                    "heldBy": [{"label": "another build was using it", "jobs": 13, "ms": 3700000}, {"label": "the simulator was taken", "jobs": 6, "ms": 1260000}, {"label": "memory was low", "jobs": 3, "ms": 830000}]},
         "agents": [\(activityAgents.filter { a in agent.map { a.contains("\"who\": \"\($0)\"") } ?? true }.joined(separator: ","))],
         "resources": [
           {"res": "xcode-build", "jobs": 31, "busyMs": 18400000, "utilization": 0.30, "waited": 23, "feltMedian": 95000, "p90Wait": 540000, "gaveUp": 2,
            "heldBy": [{"label": "another build was using it", "jobs": 13, "ms": 3700000}]},
           {"res": "sim", "jobs": 14, "busyMs": 9200000, "utilization": 0.15, "waited": 11, "feltMedian": 60000, "p90Wait": 300000, "gaveUp": 0,
            "heldBy": [{"label": "the simulator was taken", "jobs": 6, "ms": 1260000}]},
           {"res": "playwright", "jobs": 12, "busyMs": 5200000, "utilization": 0.09, "waited": 0, "gaveUp": 0, "heldBy": []},
           {"res": "test", "jobs": 9, "busyMs": 7600000, "utilization": 0.13, "waited": 4, "feltMedian": 40000, "p90Wait": 90000, "gaveUp": 0, "heldBy": []},
           {"res": "deploy", "jobs": 3, "busyMs": 1300000, "utilization": 0.02, "waited": 1, "feltMedian": 45000, "p90Wait": 45000, "gaveUp": 0, "heldBy": []}
         ],
         "days": [], "grid": \(activityGrid()),
         "machine": {"series": [], "memLow": {"at": \(minsAgo(130)), "memFree": 11.6}, "loadHigh": {"at": \(minsAgo(200)), "load": 9.4},
                     "pauses": 4, "ownerPauses": 1, "dibsPauses": 3, "overrides": []}}
        """
    }
}
#endif
