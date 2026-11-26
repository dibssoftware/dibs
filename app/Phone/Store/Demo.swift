#if DEBUG
import Foundation

// Made-up Macs and agents for screenshots and design work, in debug builds only. Launched
// with DIBS_DEMO set, the app shows this instead of reading a Mac, and sends nothing:
//   busy     questions (one only the person can do, one with five options), notes, a halt, jobs
//   calm     nothing needs the person
//   offline  the relay or the Mac can't be reached
//   look     a phone paired without --allow-actions
//   act      a phone paired with --allow-actions but not --allow-talk
//   pair     no Mac paired yet: the first launch
// The JSON goes through the same decoders as a real Mac's.
enum Demo {
    static var state: String? { ProcessInfo.processInfo.environment["DIBS_DEMO"] }
    // DIBS_DEMO_BIG: the largest text sizes, for checking layouts (this simulator's screen ignores the system setting).
    // DIBS_DEMO_AWAY=<minutes>: the person was away that long, for the catch-up.
    static var away: Double? { ProcessInfo.processInfo.environment["DIBS_DEMO_AWAY"].flatMap(Double.init) }
    static var big: Bool { ProcessInfo.processInfo.environment["DIBS_DEMO_BIG"] != nil }
    static var dark: Bool { ProcessInfo.processInfo.environment["DIBS_DEMO_DARK"] != nil }
    // Opens a screen at launch: "agents", "jobs", "thread:<to>", "question:<id>", "job:<id>".
    static var open: String? { ProcessInfo.processInfo.environment["DIBS_DEMO_OPEN"] }

    @MainActor
    static func load(into store: PhoneStore) -> Bool {
        guard let state else { return false }
        if state == "pair" {
            store.showDemo(mac: nil, threads: nil, questions: nil, board: nil, connection: .connecting)
            return true
        }
        if state == "real" { real(into: store); return true }
        let mac = PairedMac(record: PairRecord(mid: "demo", m: "", fp: "Demo", did: "demo", rt: "", name: "dibs app on iPhone", paired: 0),
                            deviceKey: Data(), talkBlob: nil, talkPub: state == "look" || state == "act" ? nil : Data([4]),
                            talkSoftware: nil, macName: "Studio Mac")
        let quiet = state == "calm"
        let t = try? JSONDecoder().decode(ThreadList.self, from: Data(threads(quiet: quiet).utf8))
        let q = try? JSONDecoder().decode(QuestionList.self, from: Data(questions(quiet: quiet).utf8))
        let b = try? JSONDecoder().decode(PageBoard.self, from: Data(board(state).utf8))
        store.showDemo(mac: mac, threads: t, questions: q, board: b,
                       connection: state == "offline" ? .offline : .ready)
        return true
    }

    // DIBS_DEMO=real: the app on a Mac's real answers, saved to DIBS_DEMO_DIR as files named
    // after their path (board_posts_0.json for /api/board?posts=0), to see real data on screen
    // without pairing a simulator.
    static var realDir: String? { state == "real" ? ProcessInfo.processInfo.environment["DIBS_DEMO_DIR"] : nil }

    static func real(_ path: String) -> String? {
        guard let dir = realDir else { return nil }
        let name = path.replacingOccurrences(of: "/api/", with: "").replacingOccurrences(of: "?", with: "_")
            .replacingOccurrences(of: "=", with: "_").replacingOccurrences(of: "&", with: "_")
        return try? String(contentsOfFile: "\(dir)/\(name).json", encoding: .utf8)
    }

    @MainActor
    private static func real(into store: PhoneStore) {
        let mac = PairedMac(record: PairRecord(mid: "real", m: "", fp: "Real", did: "real", rt: "", name: "dibs app on iPhone", paired: 0),
                            deviceKey: Data(), talkBlob: nil, talkPub: Data([4]), talkSoftware: nil, macName: "Mac")
        func decode<T: Decodable>(_ t: T.Type, _ path: String) -> T? {
            guard let s = real(path) else { return nil }
            do { return try JSONDecoder().decode(T.self, from: Data(s.utf8)) } catch { print("DEMO decode \(path): \(error)"); return nil }
        }
        store.showDemo(mac: mac, threads: decode(ThreadList.self, "/api/threads"), questions: decode(QuestionList.self, "/api/questions"),
                       board: decode(PageBoard.self, "/api/board?posts=0"), connection: .ready)
    }

    private static var now: Int { Int(Date().timeIntervalSince1970 * 1000) }
    private static func ago(_ minutes: Double) -> Int { now - Int(minutes * 60_000) }

    private static func board(_ state: String) -> String {
        let act = state != "look", talk = state != "look" && state != "act"
        let halt = state == "busy" ? #"{"at": \#(ago(4)), "until": \#(ago(-11)), "reason": "Swapping the build machine's disk", "by": "you"}"# : "null"
        return """
        {"name": "Studio Mac", "canAct": \(act), "canTalk": \(talk), "remote": true, "hold": "",
         "alerts": \(state == "busy" || state == "needs" ? #"[{"id": "ended:4790", "cause": "ended", "level": "urgent", "title": "api-server's deploy to production failed 3 times in a row", "why": "Each run stops at the database migration with exit 1.", "fix": "Ask api-server what changed in the migration before it tries again.", "who": "api-server", "since": \#(ago(12))}, {"id": "idle:sim", "cause": "idle", "level": "note", "title": "The simulator sat idle for 20 minutes while held", "fix": "Ask ios-release to let it go.", "since": \#(ago(30)), "resolvedAt": \#(ago(8))}]"# : "[]"),
         "halt": \(halt),
         "jobs": [
          {"id": 4812, "state": "running", "who": "ios-release", "res": ["xcode-build"], "purpose": "Archive build 214 for TestFlight",
           "cmd": "xcodebuild archive -scheme Shop", "project": "shop-ios", "started": \(ago(6)), "endsAt": \(ago(-4)), "ends": "about 4 min", "prio": "normal"},
          {"id": 4815, "state": "running", "who": "web-app/tests#a5d81d", "res": ["test"], "purpose": "Full test suite on the release branch",
           "cmd": "npm test", "project": "web-app", "started": \(ago(3)), "endsAt": \(ago(-2)), "ends": "about 2 min", "prio": "normal"},
          {"id": 4809, "state": "paused", "who": "api-server", "res": ["heavy"], "purpose": "Rebuild the search index",
           "cmd": "node scripts/reindex.mjs", "project": "api-server", "started": \(ago(22)), "paused": "paused for ios-release", "prio": "low"},
          {"id": 4818, "state": "waiting", "who": "web-app", "res": ["sim"], "purpose": "Screenshots for the checkout redesign",
           "place": 1, "queued": \(ago(2)), "startsAt": \(ago(-3)), "blocked": "behind ios-release", "waitingFor": "ios-release's archive to finish", "prio": "normal"},
          {"id": 4820, "state": "waiting", "who": "docs", "res": ["deploy"], "purpose": "Publish the docs site",
           "place": 2, "queued": \(ago(1)), "waitingFor": "the hold on new jobs to lift", "prio": "low"}
         ],
         "later": [
          {"id": "l1", "state": "scheduled", "who": "web-app", "res": ["playwright"], "purpose": "Nightly browser sweep of checkout", "at": \(ago(-300))},
          {"id": "l2", "state": "scheduled", "who": "web-app", "res": ["playwright"], "purpose": "Nightly browser sweep of checkout", "at": \(ago(-1740))},
          {"id": "l3", "state": "scheduled", "who": "docs", "res": ["deploy"], "purpose": "Publish the v3.2 docs after the API ships", "at": \(ago(-45))}],
         "recent": [
          {"id": 4807, "who": "ios-release", "res": ["xcode-build"], "purpose": "Archive build 213", "code": 0, "ms": 412000, "at": \(ago(52))},
          {"id": 4803, "who": "web-app/tests#a5d81d", "res": ["test"], "purpose": "Full test suite on main", "code": 1, "ms": 188000, "at": \(ago(71))},
          {"id": 4799, "who": "api-server", "res": ["deploy"], "purpose": "Deploy search to staging", "code": 0, "ms": 96000, "at": \(ago(130))}],
         "handoffs": [
          {"id": "h7", "title": "Update the API changelog for v3.2", "from": "api-server", "to": "docs", "state": "taken", "taker": "docs", "at": \(ago(40)), "takenAt": \(ago(35))},
          {"id": "h8", "title": "Check the checkout flow on a small phone", "from": "web-app", "state": "open", "at": \(ago(9))}
         ]}
        """
    }

    private static func questions(quiet: Bool) -> String {
        if quiet { return #"{"questions": [{"id": 30, "who": "web-app", "text": "Ship 2.4?", "oneWay": true, "asked": \#(ago(300)), "state": "answered", "answer": "ship it"}]}"# }
        return """
        {"questions": [
          {"id": 41, "who": "ios-release", "agent": "ios-release", "text": "App Store Connect wants a fresh sign-in before I can upload build 214.",
           "needsYou": "sign in to App Store Connect in the Safari window on your Mac", "options": ["Done", "Can't now"], "recommend": "Done",
           "purpose": "The upload stops at the sign-in page and won't go on without you.", "oneWay": true, "waiting": true, "asked": \(ago(3)), "state": "open", "prio": "high"},
          {"id": 42, "who": "web-app", "agent": "web-app", "text": "Which way do we move the sessions table before Friday's release? The old table holds 14 months of logins and the new schema splits it in two.",
           "options": ["Copy everything, then drop the old table", "Copy the last 90 days and archive the rest to S3", "Keep both tables until next month", "Rename the old table and start fresh", "Wait and decide after the release"],
           "recommend": "Copy the last 90 days and archive the rest to S3", "purpose": "It keeps the migration under 10 minutes and nothing is lost.",
           "cantUndo": "dropping the old table deletes the logins it holds", "oneWay": true, "asked": \(ago(18)), "state": "open"}
        ]}
        """
    }

    private static func threads(quiet: Bool) -> String {
        let s1 = "s-web", s2 = "s-api", s3 = "s-ios"
        let long = (0 ..< 9).map { i in
            let mine = i % 2 == 1
            let text = mine ? ["Go ahead, but keep the old index until tomorrow.", "Did the staging numbers hold up?", "Ship it."][i / 2 % 3]
                : ["Staging deploy is done. Search p95 dropped from 840 ms to 310 ms after the new index, and error rates are flat. I kept the old index around so we can switch back in one command if anything looks off overnight.",
                   "They did. I ran the load test three times against staging with 2,000 simulated users; the slowest run peaked at 420 ms.",
                   "Production deploy is queued behind the iOS archive. It starts by itself in about 4 minutes."][i / 2 % 3]
            return #"{"id": "m\#(i)", "at": \#(ago(Double(60 - i * 5))), "from": "\#(mine ? "person" : "agent")", "kind": "\#(mine ? "message" : "note")", "text": "\#(text)", "state": "delivered", "deliveredAt": \#(ago(Double(59 - i * 5))), "via": "listen"}"#
        }.joined(separator: ",")
        let unread = quiet ? 0 : 1
        return """
        {"desk": "desk", "threads": [
          {"agent": "ios-release", "to": "ios-release", "session": "\(s3)", "agentId": "main", "reach": "working", "unread": \(quiet ? 0 : 1), "last": \(ago(3)),
           "about": {"title": "Ship build 214 to the App Store", "project": "shop-ios", "branch": "release/2.4", "model": "Opus 5.5", "started": \(ago(134)), "now": {"text": "Uploading the archive to App Store Connect", "at": \(ago(0.3))}, "asked": "Get 2.4 out today: bump the build, fix the order history crash Sentry keeps reporting, take screenshots for all six sizes and upload. Ask me before you submit for review."},
           "task": {"name": "release-2.4", "text": "Archive is signed. Upload stopped at the App Store Connect sign-in.", "state": "doing", "at": \(ago(4)), "eta": \(ago(-20)), "posts": 6}, "messages": [
            {"id": "q41", "at": \(ago(3)), "from": "agent", "kind": "question", "text": "App Store Connect wants a fresh sign-in before I can upload build 214.", "questionId": 41, "state": "\(quiet ? "answered" : "open")"}]},
          {"agent": "ios-release", "label": "general-purpose", "to": "ios-release/general-purpose#c09e11", "session": "\(s3)", "agentId": "ac09e11", "reach": "working", "about": {"kind": "general-purpose", "brief": "Take the release screenshots", "model": "Sonnet 5.5", "project": "shop-ios", "now": {"text": "Running the screenshot UI tests", "at": \(ago(1))}, "asked": "Take App Store screenshots of the home, product and checkout screens on all six device sizes, light mode, and put them in fastlane/screenshots."}, "unread": 0, "last": \(ago(5)), "messages": [
            {"id": "n1", "at": \(ago(5)), "from": "agent", "kind": "note", "text": "Screenshots for all six sizes are in the release folder."}]},
          {"agent": "ios-release", "label": "Explore", "to": "ios-release/Explore#77ab20", "session": "\(s3)", "agentId": "a77ab20", "reach": "ended", "about": {"kind": "Explore", "brief": "Find the order history crash", "finished": true, "model": "Haiku 4.5", "project": "shop-ios"}, "alive": false, "unread": 0, "last": \(ago(26)), "messages": [
            {"id": "n2", "at": \(ago(26)), "from": "agent", "kind": "note", "text": "Found the crash: a nil image URL in the order history cell."}]},
          {"agent": "web-app", "to": "web-app", "session": "\(s1)", "agentId": "main", "reach": "listening", "listening": true, "unread": 0, "last": \(ago(18)),
           "about": {"title": "Split the sessions table for v3", "project": "web-app", "branch": "sessions-split", "model": "Opus 5.5", "started": \(ago(260)), "asked": "The sessions table is 40 GB and every login query scans it. Split it into active and archived before Friday."},
           "task": {"name": "sessions-split", "text": "Migration written and tested on a copy. Waiting on you to pick how to move the old rows.", "state": "overdue", "at": \(ago(18)), "eta": \(ago(5)), "posts": 9}, "messages": [
            {"id": "q42", "at": \(ago(18)), "from": "agent", "kind": "question", "text": "Which way do we move the sessions table before Friday's release?", "questionId": 42, "state": "\(quiet ? "answered" : "open")"},
            {"id": "q43", "at": \(ago(40)), "from": "agent", "kind": "decided", "text": "Put the new sessions table on Postgres 16 or stay on 14?", "options": ["Postgres 16", "Stay on 14"], "recommend": "Postgres 16", "why": "16 is what staging already runs, so the migration is tested there.", "questionId": 43, "state": "decided", "answer": "Postgres 16"}]},
          {"agent": "web-app", "label": "tests", "to": "web-app/tests#a5d81d", "session": "\(s1)", "agentId": "aa5d81d", "reach": "working", "about": {"kind": "general-purpose", "brief": "Run the full suite on the release branch", "model": "Sonnet 5.5", "project": "web-app", "branch": "sessions-split", "now": {"text": "Run the integration tests again", "at": \(ago(0.5))}}, "unread": \(unread), "last": \(ago(7)), "messages": [
            {"id": "n3", "at": \(ago(7)), "from": "agent", "kind": "note", "text": "All 412 tests pass on the release branch. Two were flaky on the first run and passed on the retry; I opened an issue for each."}]},
          {"agent": "api-server", "to": "api-server", "session": "\(s2)", "agentId": "main", "reach": "listening", "listening": true, "unread": \(unread), "last": \(ago(15)),
           "about": {"title": "Faster search with the new index", "project": "api-server", "branch": "search-index", "model": "Opus 5.5", "started": \(ago(95))}, "messages": [\(long)]},
          {"agent": "docs", "to": "docs", "session": "s-docs", "agentId": "main", "reach": "ended", "alive": false, "unread": 0, "last": \(ago(190)), "about": {"title": "Docs for API v3.2", "project": "docs", "model": "Sonnet 5.5"}, "messages": [
            {"id": "n4", "at": \(ago(190)), "from": "agent", "kind": "note", "text": "The v3.2 docs are live."}]},
          {"agent": "desk", "to": "desk", "desk": true, "agentId": "main", "reach": "idle", "unread": 0, "last": \(ago(600)), "messages": []}
        ]}
        """
    }
}
#endif
