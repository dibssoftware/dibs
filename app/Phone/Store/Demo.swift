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
    static var ipad: Bool { ProcessInfo.processInfo.environment["DIBS_DEMO_IPAD"] != nil }
    // DIBS_DEMO_SEND=slow: a message sent stays Sending; fail: it isn't sent.
    static var send: String? { ProcessInfo.processInfo.environment["DIBS_DEMO_SEND"] }
    // DIBS_DEMO_OUTBOX=1: the opened thread ends with one message delivered, one sending and one not sent.
    // DIBS_DEMO_TYPE=<words>: the opened thread's field holds these words, with the keyboard up.
    static var typing: String? { ProcessInfo.processInfo.environment["DIBS_DEMO_TYPE"] }

    static func outbox() -> Outbox {
        var o = Outbox()
        guard ProcessInfo.processInfo.environment["DIBS_DEMO_OUTBOX"] != nil, let open, open.hasPrefix("thread:") else { return o }
        let to = String(open.dropFirst(7))
        let t = Double(now)
        o.add(to: to, text: "Sounds good. Ship PokerStars once the tests pass.", at: t - 40_000, id: "d1")
        o.delivered("d1")
        o.add(to: to, text: "And keep the old parser around until Friday.", at: t - 20_000, id: "d2")
        o.failed("d2", why: "Couldn't reach your Mac. Nothing was sent.")
        o.add(to: to, text: "What's left after GG?", at: t, id: "d3")
        return o
    }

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
        // DIBS_DEMO=old: a dibs with no /api/agents, so the screens fall back to the threads.
        let w = state == "old" ? nil : try? JSONDecoder().decode(WorkList.self, from: Data(work(quiet: quiet).utf8))
        store.showDemo(mac: mac, threads: t, questions: q, board: b, work: w,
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
         "alerts": \(state == "busy" || state == "needs" ? #"[{"id": "ended:4790", "cause": "ended", "level": "urgent", "title": "api-server's deploy to production failed 3 times in a row", "why": "Each run stops at the database migration with exit 1.", "fix": "Ask api-server what changed in the migration before it tries again.", "who": "api-server", "since": \#(ago(12))}, {"id": "wait:#4818", "cause": "wait", "level": "urgent", "job": 4818, "who": "web-app", "title": "web-app's \"Screenshots for the checkout redesign\" has waited 14 min for the simulator", "why": "ios-release's archive has the simulator and runs about 4 more minutes.", "fix": "If the screenshots can't wait, let them go first; ios-release's archive carries on after.", "run": "dibs boost 4818 urgent -m \"why\"", "since": \#(ago(14))}, {"id": "idle:sim", "cause": "idle", "level": "note", "title": "The simulator sat idle for 20 minutes while held", "fix": "Ask ios-release to let it go.", "since": \#(ago(30)), "resolvedAt": \#(ago(8))}]"# : "[]"),
         "halt": \(halt),
         "jobs": [
          {"id": 4812, "state": "running", "who": "ios-release", "res": ["xcode-build"], "purpose": "Archive build 214 for TestFlight",
           "cmd": "xcodebuild archive -scheme Shop", "project": "shop-ios", "started": \(ago(6)), "endsAt": \(ago(-4)), "ends": "about 4 min", "prio": "normal"},
          {"id": 4822, "state": "running", "who": "poker", "res": ["test"], "purpose": "GG parser tests", "cmd": "npm test -- gg", "project": "poker", "started": \(ago(1)), "endsAt": \(ago(-1)), "prio": "normal"},
          {"id": 4815, "state": "running", "who": "web-app/tests#a5d81d", "res": ["test"], "purpose": "Full test suite on the release branch",
           "cmd": "npm test", "project": "web-app", "started": \(ago(3)), "endsAt": \(ago(-2)), "ends": "about 2 min", "prio": "normal"},
          {"id": 4809, "state": "paused", "who": "api-server", "res": ["heavy"], "purpose": "Rebuild the search index",
           "cmd": "node scripts/reindex.mjs", "project": "api-server", "started": \(ago(22)), "paused": "paused for ios-release", "prio": "low"},
          {"id": 4818, "state": "waiting", "who": "web-app", "res": ["sim"], "purpose": "Screenshots for the checkout redesign",
           "place": 2, "queued": \(ago(2)), "startsAt": \(ago(-3)), "blocked": "behind ios-release", "waitingFor": "ios-release's archive to finish", "prio": "normal"},
          {"id": 4820, "state": "waiting", "who": "docs", "res": ["deploy"], "purpose": "Publish the docs site",
           "place": 2, "queued": \(ago(1)), "waitingFor": "the hold on new jobs to lift", "prio": "low"}
         ],
         "later": [
          {"id": "l1", "state": "scheduled", "who": "web-app", "res": ["playwright"], "purpose": "Nightly browser sweep of checkout", "at": \(ago(-300))},
          {"id": "l2", "state": "scheduled", "who": "web-app", "res": ["playwright"], "purpose": "Nightly browser sweep of checkout", "at": \(ago(-1740))},
          {"id": "l3", "state": "scheduled", "who": "docs", "res": ["deploy"], "purpose": "Publish the v3.2 docs after the API ships", "at": \(ago(-45))}],
         "recent": [
          {"id": 4821, "who": "poker", "res": ["test"], "purpose": "Full test suite", "code": 0, "ms": 124000, "at": \(ago(4))},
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
           "cantUndo": "dropping the old table deletes the logins it holds", "oneWay": true, "asked": \(ago(18)), "state": "open"},
          {"id": 44, "who": "poker", "agent": "poker", "text": "The GG parser passes all 128 hands. Should I merge gg-import into main now?",
           "oneWay": true, "asked": \(ago(1)), "state": "open"}
        ]}
        """
    }

    private static func threads(quiet: Bool) -> String {
        let s1 = "s-web", s2 = "s-api", s3 = "s-ios", s4 = "s-poker"
        let long = (0 ..< 9).map { i in
            let mine = i % 2 == 1
            let text = mine ? ["Go ahead, but keep the old index until tomorrow.", "Did the staging numbers hold up?", "Ship it."][i / 2 % 3]
                : ["Staging deploy is done. Search p95 dropped from 840 ms to 310 ms after the new index, and error rates are flat. I kept the old index around so we can switch back in one command if anything looks off overnight.",
                   "They did. I ran the load test three times against staging with 2,000 simulated users; the slowest run peaked at 420 ms.",
                   "Production deploy is queued behind the iOS archive. It starts by itself in about 4 minutes."][i / 2 % 3]
            return #"{"id": "m\#(i)", "at": \#(ago(Double(90 - i * 5))), "from": "\#(mine ? "person" : "agent")", "kind": "\#(mine ? "message" : "note")", "text": "\#(text)", "state": "delivered", "deliveredAt": \#(ago(Double(89 - i * 5))), "via": "listen", "seen": true}"#
        }.joined(separator: ",")
        let unread = quiet ? 0 : 1
        let shots = (1 ... 6).map { #"{"id": "ios-shot-\#($0)", "kind": "image", "name": "iphone-\#(["6.9", "6.5", "6.3", "5.5", "ipad-13", "ipad-11"][$0 - 1]).png", "size": 412000}"# }.joined(separator: ",")
        return """
        {"desk": "desk", "threads": [
          {"agent": "poker", "to": "poker", "session": "\(s4)", "agentId": "main", "reach": "working", "unread": \(quiet ? 0 : 2), "last": \(ago(1)),
           "about": {"title": "Poker hand tracker", "project": "poker", "branch": "gg-import", "model": "Opus 5.5", "started": \(ago(180)), "now": {"text": "Editing parsers/gg.ts", "at": \(ago(0.2))}, "asked": "Build a hand tracker for my PokerStars and GG sessions: import the hand histories, store them, and show each hand with its actions."},
           "messages": [
            {"id": "p1", "at": \(ago(70)), "from": "agent", "kind": "note", "badge": "doing", "text": "Reading the PokerStars export format", "seen": true},
            {"id": "p2", "at": \(ago(64)), "from": "agent", "kind": "note", "badge": "doing", "text": "Parser handles 6-max and 9-max tables", "seen": true},
            {"id": "p3", "at": \(ago(60)), "from": "agent", "kind": "note", "badge": "doing", "text": "Storing hands in SQLite, one row per action", "seen": true},
            {"id": "p4", "at": \(ago(42)), "from": "agent", "kind": "note", "badge": "done", "summary": "The PokerStars parser is in", "body": "It reads **hand, seat, position and every action**, and writes them to `hands.sqlite`.\\n\\n- 6-max and 9-max tables\\n- Run it twice boards\\n- Players sitting out", "text": "The PokerStars parser is in", "seen": true},
            {"id": "p5", "at": \(ago(38)), "from": "agent", "kind": "note", "text": "Here's the hand view with the parsed actions.", "attachments": [{"id": "hand-view", "kind": "image", "name": "hand-view-wide.png", "size": 301872, "thumb": "\(thumb("hand-view-wide.png"))"}], "seen": true},
            {"id": "p6", "at": \(ago(30)), "from": "person", "kind": "message", "text": "Looks good. What about GG files?", "state": "delivered", "deliveredAt": \(ago(29)), "via": "tool"},
            {"id": "p7", "at": \(ago(28)), "from": "agent", "kind": "note", "text": "GG files put the timestamp in UTC and number seats from 0. Start on them now, or ship PokerStars first?", "options": ["Start on GG now", "Ship PokerStars first"], "seen": true},
            {"id": "p8", "at": \(ago(27)), "from": "person", "kind": "message", "text": "Start on GG now", "answers": {"messageId": "p7", "option": "Start on GG now"}, "state": "delivered", "deliveredAt": \(ago(27)), "via": "tool"},
            {"id": "p9", "at": \(ago(9)), "from": "agent", "kind": "note", "text": "The 128 hands from last night's session, and what I found in them.", "attachments": [
              {"id": "hands-csv", "kind": "csv", "name": "hands-2026-11-25.csv", "size": 9214, "rows": 128, "cols": 9},
              {"id": "edge-md", "kind": "report", "name": "edge-cases.md", "size": 1480, "title": "Edge cases in the PokerStars export", "excerpt": "I parsed 128 hands from last night's session. Five kinds of hand need care, and two of them broke the first parser."}], "seen": \(quiet)},
            {"id": "p10", "at": \(ago(2)), "from": "agent", "kind": "note", "text": "Which should the hand list sort by first?", "poll": {"id": "p3", "question": "Which should the hand list sort by first?", "options": ["Biggest pots", "Newest hands", "Biggest losses"], "multi": false, "votes": {"Biggest pots": ["poker/Explore#77ab20"], "Biggest losses": ["api-server"]}, "closed": false, "closesAt": \(ago(-40))}, "seen": \(quiet)},
            {"id": "p11", "at": \(ago(1)), "from": "agent", "kind": "question", "text": "The GG parser passes all 128 hands. Should I merge gg-import into main now?", "questionId": 44, "state": "\(quiet ? "answered" : "open")"}]},
          {"agent": "poker", "label": "Explore", "to": "poker/Explore#77ab20", "session": "\(s4)", "agentId": "a77ab21", "reach": "working", "about": {"kind": "Explore", "brief": "Find how GG numbers its seats", "model": "Haiku 4.5", "project": "poker"}, "unread": 0, "last": \(ago(3)), "messages": [
            {"id": "e1", "at": \(ago(3)), "from": "agent", "kind": "note", "text": "GG numbers seats from 0 and skips empty ones."}]},
          {"agent": "ios-release", "to": "ios-release", "session": "\(s3)", "agentId": "main", "reach": "working", "unread": \(unread), "last": \(ago(3)),
           "about": {"title": "Ship build 214 to the App Store", "project": "shop-ios", "branch": "release/2.4", "model": "Opus 5.5", "started": \(ago(134)), "now": {"text": "Uploading the archive to App Store Connect", "at": \(ago(0.3))}, "asked": "Get 2.4 out today: bump the build, fix the order history crash Sentry keeps reporting, take screenshots for all six sizes and upload. Ask me before you submit for review."},
           "task": {"name": "release-2.4", "text": "Archive is signed. Upload stopped at the App Store Connect sign-in.", "state": "doing", "at": \(ago(4)), "eta": \(ago(-20)), "posts": 6}, "messages": [
            {"id": "i1", "at": \(ago(50)), "from": "agent", "kind": "note", "text": "Screenshots for all six sizes.", "attachments": [\(shots)], "seen": true},
            {"id": "i2", "at": \(ago(44)), "from": "agent", "kind": "note", "text": "The checkout flow on the smallest phone, start to finish.", "attachments": [{"id": "flow-mov", "kind": "video", "name": "checkout-flow.mov", "size": 9800000, "seconds": 14, "thumb": "\(thumb("checkout-flow-wide.png"))"}], "seen": true},
            {"id": "i3", "at": \(ago(12)), "from": "agent", "kind": "note", "badge": "done", "text": "Release notes for build 214 are ready.", "attachments": [{"id": "notes-pdf", "kind": "pdf", "name": "release-notes-214.pdf", "title": "Release notes, build 214", "size": 1258291, "pages": 12, "thumb": "\(thumb("release-notes-wide.png"))"}], "seen": true},
            {"id": "q41", "at": \(ago(3)), "from": "agent", "kind": "question", "text": "App Store Connect wants a fresh sign-in before I can upload build 214.", "questionId": 41, "state": "\(quiet ? "answered" : "open")", "attachments": [{"id": "signin", "kind": "image", "name": "asc-sign-in-wide.png", "size": 210000, "thumb": "\(thumb("asc-sign-in-wide.png"))"}]}]},
          {"agent": "ios-release", "label": "general-purpose", "to": "ios-release/general-purpose#c09e11", "session": "\(s3)", "agentId": "ac09e11", "reach": "ended", "alive": false, "about": {"kind": "general-purpose", "brief": "Take the release screenshots", "model": "Sonnet 5.5", "project": "shop-ios", "finished": true}, "unread": 0, "last": \(ago(50)), "messages": [
            {"id": "n1", "at": \(ago(50)), "from": "agent", "kind": "note", "text": "Screenshots for all six sizes are in the release folder."}]},
          {"agent": "web-app", "to": "web-app", "session": "\(s1)", "agentId": "main", "reach": "listening", "listening": true, "unread": 0, "last": \(ago(18)),
           "about": {"title": "Split the sessions table for v3", "project": "web-app", "branch": "sessions-split", "model": "Opus 5.5", "started": \(ago(260)), "asked": "The sessions table is 40 GB and every login query scans it. Split it into active and archived before Friday."},
           "task": {"name": "sessions-split", "text": "Migration written and tested on a copy. Waiting on you to pick how to move the old rows.", "state": "overdue", "at": \(ago(18)), "eta": \(ago(5)), "posts": 9}, "messages": [
            {"id": "q43", "at": \(ago(40)), "from": "agent", "kind": "decided", "text": "Put the new sessions table on Postgres 16 or stay on 14?", "options": ["Postgres 16", "Stay on 14"], "recommend": "Postgres 16", "why": "16 is what staging already runs, so the migration is tested there.", "questionId": 43, "state": "decided", "answer": "Postgres 16"},
            {"id": "w1", "at": \(ago(36)), "from": "agent", "kind": "note", "text": "The migration and before and after screenshots of the login page.", "attachments": [
              {"id": "screens-link", "kind": "link", "name": "screens", "isDir": true, "items": 34, "path": "/Users/demo/web-app/screens"},
              {"id": "migrate-link", "kind": "link", "name": "migrate-sessions.sql", "size": 4120, "path": "/Users/demo/web-app/db/migrate-sessions.sql"},
              {"id": "old-plan", "kind": "file", "name": "old-plan.md", "gone": true},
              {"id": "env", "kind": "file", "name": "staging.env", "refused": true}], "seen": true},
            {"id": "w2", "at": \(ago(25)), "from": "agent", "kind": "note", "badge": "needs-you", "text": "The staging database password expired, so I can't run the migration test until it's reset.", "seen": true},
            {"id": "q42", "at": \(ago(18)), "from": "agent", "kind": "question", "text": "Which way do we move the sessions table before Friday's release?", "questionId": 42, "state": "\(quiet ? "answered" : "open")"}]},
          {"agent": "web-app", "label": "tests", "to": "web-app/tests#a5d81d", "session": "\(s1)", "agentId": "aa5d81d", "reach": "working", "about": {"kind": "general-purpose", "brief": "Run the full suite on the release branch", "model": "Sonnet 5.5", "project": "web-app", "branch": "sessions-split", "now": {"text": "Run the integration tests again", "at": \(ago(0.5))}}, "unread": \(unread), "last": \(ago(7)), "messages": [
            {"id": "n3", "at": \(ago(7)), "from": "agent", "kind": "note", "text": "All 412 tests pass on the release branch. Two were flaky on the first run and passed on the retry; I opened an issue for each."}]},
          {"agent": "api-server", "to": "api-server", "session": "\(s2)", "agentId": "main", "reach": "listening", "listening": true, "unread": \(unread), "last": \(ago(15)),
           "about": {"title": "Faster search with the new index", "project": "api-server", "branch": "search-index", "model": "Opus 5.5", "started": \(ago(95))}, "messages": [\(long),
            {"id": "a20", "at": \(ago(20)), "from": "agent", "kind": "note", "summary": "How the new search index works, and what it cost to build", "body": "\(longBody)", "text": "How the new search index works, and what it cost to build", "seen": true},
            {"id": "a21", "at": \(ago(15)), "from": "agent", "kind": "note", "text": "Staging has served every search from the new index for an hour: p95 is 310 ms and nothing has errored.\\n\\nShould I switch production over tonight, after the iOS archive finishes?", "seen": \(quiet)}]},
          {"agent": "docs", "to": "docs", "session": "s-docs", "agentId": "main", "reach": "ended", "alive": false, "unread": 0, "last": \(ago(190)), "about": {"title": "Docs for API v3.2", "project": "docs", "model": "Sonnet 5.5"}, "messages": [
            {"id": "d1", "at": \(ago(240)), "from": "agent", "kind": "poll", "text": "Which theme for the v3.2 docs?", "poll": {"id": "p1", "question": "Which theme for the v3.2 docs?", "options": ["Keep the current one", "The new dark theme"], "votes": {"Keep the current one": ["person", "api-server"], "The new dark theme": ["web-app"]}, "closed": true}},
            {"id": "n4", "at": \(ago(190)), "from": "agent", "kind": "note", "text": "The v3.2 docs are live."}]},
          {"agent": "desk", "to": "desk", "desk": true, "agentId": "main", "reach": "idle", "unread": 0, "last": \(ago(600)), "messages": []}
         ],
         "between": [
          {"id": "b1", "at": \(ago(33)), "from": "web-app", "to": "api-server", "text": "Use the staging database for the migration test, not a copy. The copy is a week old."},
          {"id": "b2", "at": \(ago(31)), "from": "api-server", "to": "web-app", "text": "Done. Staging has the new index too, so search keeps working through the move."},
          {"id": "b3", "at": \(ago(6)), "from": "poker", "to": "api-server", "text": "Is the hands table safe to read while you rebuild the index?"}
         ]}
        """
    }
}
#endif
