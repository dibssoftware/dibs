import Foundation
import Testing

// The Activity tab: agents' tasks from their posts, the history as sentences, and the stats.
@Suite("Activity")
struct ActivityTests {
    let now = Date(ms: 100_000_000)

    func posts(_ json: String) -> [ProgressPost] { try! JSONDecoder().decode([ProgressPost].self, from: Data(json.utf8)) }
    func past(_ json: String) -> Activity.Past { try! JSONDecoder().decode(Activity.Past.self, from: Data(json.utf8)) }
    func stats(_ json: String) -> Stats { try! JSONDecoder().decode(Stats.self, from: Data(json.utf8)) }
    func event(_ json: String) -> Activity.Event { try! JSONDecoder().decode(Activity.Event.self, from: Data(json.utf8)) }

    @Test func openTasksComeFirstWithLateAndBlockedOnTopThenFinishedNewestFirst() {
        let list = posts("""
        [{"at": 99000000, "who": "a", "task": "fresh", "state": "doing", "eta": 101000000, "text": "on it"},
         {"at": 98000000, "who": "b", "task": "late", "state": "doing", "eta": 99500000, "text": "almost"},
         {"at": 97000000, "who": "c", "task": "stuck", "state": "blocked", "text": "need a key"},
         {"at": 96000000, "who": "a", "task": "old", "state": "done", "text": "shipped"},
         {"at": 99900000, "who": "b", "task": "new", "state": "done", "text": "merged"}]
        """)
        let (open, closed) = Activity.tasks(list, now: now)
        #expect(open.map(\.title) == ["late", "stuck", "fresh"])
        #expect(closed.map(\.title) == ["new", "old"])
        #expect(Activity.state(open[0], now: now) == .late)
        #expect(Activity.state(open[1], now: now) == .blocked)
    }

    @Test func aTaskKeepsEveryPostNewestFirstAndSaysWhereTheWorkIs() {
        let list = posts("""
        [{"at": 90000000, "who": "a", "task": "t", "state": "doing", "text": "first", "project": "web", "branch": "fix"},
         {"at": 95000000, "who": "a", "task": "t", "state": "doing", "text": "second", "project": "web", "branch": "fix"}]
        """)
        let t = Activity.tasks(list, now: now).open[0]
        #expect(t.posts.map(\.text) == ["second", "first"])
        #expect(Activity.place(t) == "web on fix")
    }

    @Test func historyDecodesThePagesShapeAndSkipsAnEventItCantRead() {
        let h = past("""
        {"since": "7d", "from": 1, "until": 2, "lines": ["Nobody had to wait."],
         "resources": {"sim": {"busyMs": 60000, "waits": 0, "waitMs": 0, "p50WaitMs": null, "p90WaitMs": null, "peakQueue": 0, "timeouts": 0, "mostly": null}},
         "agents": {"web": {"runs": 2, "holdMs": 60000, "waitMs": 0, "timeouts": 0}, "null": {"runs": 0, "holdMs": 5, "waitMs": 0, "timeouts": 0}},
         "hourly": [], "changes": [],
         "events": [{"at": 5, "kind": "end", "id": 3, "res": ["sim"], "who": "web", "ms": 60000, "code": 0}, {"kind": "broken"}]}
        """)
        #expect(h.since == "7d")
        #expect(h.lines == ["Nobody had to wait."])
        #expect(h.events.count == 1, "one bad event drops that line, not the history")
        #expect(Activity.agents(h).map(\.who) == ["web"], "events with no agent aren't an agent")
        #expect(Activity.waitFacts(h.resources["sim"]!) == "Nobody had to wait.")
    }

    @Test func eventsReadAsWhatTheyWereAboutAndWhatHappened() {
        let built = event(#"{"at": 1, "kind": "end", "res": ["xcode-build"], "ms": 240000, "code": 0, "purpose": "Archive build 213"}"#)
        #expect(Activity.title(built) == "Archive build 213")
        #expect(Activity.line(built) == .init(text: "Finished in 4m", tone: .worked))
        #expect(Activity.title(event(#"{"at": 1, "kind": "wait", "res": ["sim", "xcode-build"]}"#)) == "Simulator and Xcode builds")
        #expect(Activity.line(event(#"{"at": 1, "kind": "start", "res": ["sim"], "ms": 125000}"#))?.text == "Started after waiting 2m")
        #expect(Activity.line(event(#"{"at": 1, "kind": "start", "res": ["sim"], "ms": 0}"#))?.text == "Started")
        #expect(Activity.line(event(#"{"at": 1, "kind": "end", "res": ["test"], "ms": 30000, "code": 1}"#)) == .init(text: "Failed after 30s, exit 1", tone: .failed))
        #expect(Activity.line(event(#"{"at": 1, "kind": "end", "res": ["test"], "ms": 30000, "code": 143}"#))?.tone == .paused, "a signal is a stop, not a failure")
        #expect(Activity.line(event(#"{"at": 1, "kind": "end", "res": ["sim"], "ms": 60000, "code": null}"#))?.text == "Let go after 1m", "a hold has no exit code")
        #expect(Activity.line(event(#"{"at": 1, "kind": "timeout", "res": "sim", "ms": 480000}"#))?.text == "Gave up waiting after 8m")
        #expect(Activity.line(event(#"{"at": 1, "kind": "requeue", "res": ["test"], "why": "memory"}"#))?.text == "Sent back in line: used too much memory")
        #expect(Activity.line(event(#"{"at": 1, "kind": "sample"}"#)) == nil)
    }

    @Test func aChangeByHandNamesWhoDidItAndFromWhere() {
        let mine = event(#"{"at": 1, "kind": "override", "act": "stop", "id": 4803, "who": "web", "by": "the person", "byAgent": false, "via": "iPhone", "reason": "stuck"}"#)
        #expect(Activity.change(mine) == "You stopped web's #4803 from iPhone: stuck")
        let agents = event(#"{"at": 1, "kind": "override", "act": "boost", "id": 12, "who": "ios", "prio": "urgent", "by": "web", "byAgent": true}"#)
        #expect(Activity.change(agents) == "web set ios's #12 to urgent")
        let old = event(#"{"at": 1, "kind": "override", "act": "pause", "id": 3, "by": "agent"}"#)
        #expect(Activity.change(old) == "An agent paused #3", "0.0.91 to 0.0.109 wrote by: agent")
        let cap = event(#"{"at": 1, "kind": "override", "act": "cap", "who": "docs", "prio": "low", "by": "the person"}"#)
        #expect(Activity.change(cap) == "You capped docs at low")
        let sub = event(#"{"at": 1, "kind": "override", "act": "pause", "id": 7, "who": "web/tests#a1", "by": "the person"}"#)
        #expect(Activity.change(sub) { _ in "tests" } == "You paused tests's #7", "a subagent by its own name")
    }

    @Test func theTimelineFallsIntoDaysNewestFirst() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        let noon = Date(timeIntervalSince1970: 86_400 * 10 + 43_200)
        let ms = { (d: Date) in d.timeIntervalSince1970 * 1000 }
        let list = [ms(noon) - 1000, ms(noon) - 86_400_000, ms(noon) - 3_600_000].map { event(#"{"at": \#($0), "kind": "wait"}"#) }
        let days = Activity.days(list, now: noon, calendar: cal)
        #expect(days.map(\.title).prefix(2) == ["Today", "Yesterday"])
        #expect(days[0].events.count == 2)
        #expect(days[0].events[0].at > days[0].events[1].at)
    }

    @Test func fileLeasesAddUpToOneRowAndTheMostWaitedOnComesFirst() {
        let h = past("""
        {"since": "1d", "from": 1, "until": 2, "lines": [], "agents": {}, "changes": [], "events": [],
         "resources": {"files:src/a.js": {"busyMs": 1000, "waits": 1, "waitMs": 500}, "files:src/b.js": {"busyMs": 2000, "waits": 2, "waitMs": 700},
                       "sim": {"busyMs": 9000, "waits": 3, "waitMs": 60000, "p50WaitMs": 20000, "p90WaitMs": 40000, "peakQueue": 3, "timeouts": 1, "mostly": [14, 3]}}}
        """)
        let rows = Activity.resources(h)
        #expect(rows.map(\.name) == ["Simulator", "File locks"])
        #expect(rows[1].stats.waits == 3)
        #expect(Activity.waitFacts(rows[0].stats) == "3 waits, 1m in all. Usually 20s, 1 in 10 over 40s. Up to 3 in line. Mostly 2 PM to 5 PM. 1 gave up.")
    }

    @Test func todaysHoursComeFromTheGridRowForToday() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        let day = 86_400_000.0 * 10
        let run = (0 ..< 24).map { $0 == 9 ? "1800000" : "0" }.joined(separator: ",")
        let zeros = Array(repeating: "0", count: 24).joined(separator: ",")
        let s = stats("""
        {"since": 0, "until": 1, "totals": {"jobs": 1, "runMs": 1, "waitMs": 0}, "agents": [], "resources": [], "days": [],
         "grid": [{"day": \(day - 86_400_000), "run": [\(zeros)], "wait": [\(zeros)]}, {"day": \(day), "run": [\(run)], "wait": [\(zeros)]}]}
        """)
        let hours = Activity.today(s, now: Date(ms: day + 3_600_000 * 15), calendar: cal)
        #expect(hours?.count == 24)
        #expect(hours?[9].runMin == 30)
        #expect(Activity.today(s, now: Date(ms: day + 86_400_000 * 3), calendar: cal) == nil, "no row for today, no chart")
    }

    @Test func anAgentsNumbersReadAsSentencesAndItsEndingsGroupByKind() {
        let s = stats("""
        {"since": 0, "until": 1, "totals": {"jobs": 4, "runMs": 1, "waitMs": 0}, "resources": [], "days": [], "grid": [],
         "agents": [{"who": "web", "jobs": 4, "runMs": 7200000, "waitMs": 840000, "waited": 2, "feltMedian": 60000, "p90Wait": 300000,
                     "runs": 4, "failed": 1, "codes": {"0": 2, "1": 1, "143": 1}, "posts": 2, "tasksDone": 1, "blockedMs": 600000, "blockedNow": 1}]}
        """)
        let a = s.agents[0]
        #expect(Activity.facts(a) == "4 jobs. Ran 2h, waited 14m. 1 of 4 runs failed.")
        #expect(Activity.detail(a).first == "2 of 4 jobs had to wait, usually 1m; 1 in 10 waited over 5m.")
        #expect(Activity.detail(a).contains("It was blocked for 10m and still is."))
        let ends = Activity.endings(a)
        #expect(ends.map(\.label) == ["Worked", "Exit 1", "Exit 143"])
        #expect(ends.map(\.kind) == [.worked, .failed, .stopped])
    }
}
