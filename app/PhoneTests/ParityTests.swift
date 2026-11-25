import Foundation
import Testing

// What the phone shows so it can do what the page and the Mac app do: every kind of thing that
// needs the person, agents filtered and folded, each resource's line, file locks, why a job
// waits, a run for later to cancel, and an agent's own progress posts.
@Suite("Parity with the page")
struct ParityTests {
    let now = Date(ms: 100_000_000)

    func board(_ json: String) -> PageBoard { try! JSONDecoder().decode(PageBoard.self, from: Data(json.utf8)) }
    func questions(_ json: String) -> QuestionList { try! JSONDecoder().decode(QuestionList.self, from: Data(json.utf8)) }

    // MARK: Needs you

    let asked = """
    {"questions": [
      {"id": 1, "who": "api", "text": "Rotate the key?", "oneWay": true, "asked": 99000000, "state": "open"},
      {"id": 2, "who": "web", "text": "Tabs or spaces?", "oneWay": false, "asked": 99500000, "state": "decided", "answer": "spaces", "answeredAt": 99600000, "why": "the repo uses spaces"},
      {"id": 3, "who": "web", "text": "Blue or green?", "oneWay": false, "recommend": "blue", "asked": 99700000, "state": "open"},
      {"id": 4, "who": "old", "text": "Ancient?", "oneWay": false, "asked": 1000, "state": "decided", "answer": "yes", "answeredAt": 2000},
      {"id": 5, "who": "ios", "text": "Sign in?", "oneWay": true, "waiting": true, "asked": 99800000, "state": "open"}
    ]}
    """

    var threads: [AgentThread] {
        RulesTests.threads("""
        {"threads": [{"agent": "web", "to": "web", "unread": 1, "last": 99900000, "messages": [
          {"id": "q2", "at": 99500000, "from": "agent", "kind": "question", "text": "Tabs or spaces?", "questionId": 2, "state": "decided"},
          {"id": "q3", "at": 99700000, "from": "agent", "kind": "question", "text": "Blue or green?", "questionId": 3, "state": "open"},
          {"id": "d1", "at": 99800000, "from": "agent", "kind": "decided", "text": "Kept the old index", "answer": "keep it"},
          {"id": "n1", "at": 99900000, "from": "agent", "kind": "note", "text": "Deployed."}]}]}
        """)
    }

    @Test func decisionsAgentsMadeAloneShowNewestFirstUntilTheThreadIsOpened() {
        let qs = questions(asked).questions
        let d = Inbox.decisions(threads, questions: qs, seen: [:], now: now)
        #expect(d.map(\.text) == ["Kept the old index", "Blue or green?", "Tabs or spaces?"])
        #expect(d[1].pending && d[1].chose == "blue", "an open two-way question shows what the agent leans to")
        #expect(d[2].chose == "spaces" && d[2].why == "the repo uses spaces")
        // A day-old one that never reached a thread is old news.
        #expect(!d.contains { $0.text == "Ancient?" })
        #expect(Inbox.decisions(threads, questions: qs, seen: ["web": 99900000], now: now).isEmpty)
    }

    @Test func needsYouOrdersQuestionsThenUrgentAlertsThenUnclaimedWorkThenNotes() {
        let b = board("""
        {"jobs": [], "handoffs": [
          {"id": "h1", "title": "Write the changelog", "from": "api", "state": "open", "at": 5},
          {"id": "h2", "title": "Fix login", "from": "web", "state": "taken", "taker": "ios", "at": 3},
          {"id": "h3", "title": "Check the docs", "from": "web", "state": "open", "at": 2}],
         "alerts": [
          {"id": "memory", "cause": "memory", "level": "urgent", "title": "Memory is low", "fix": "Close Xcode", "since": 10},
          {"id": "failed:#3", "cause": "ended", "level": "warn", "title": "Tests failed", "fix": "web runs it again", "since": 20},
          {"id": "crash:1", "cause": "dibs", "level": "urgent", "title": "dibs crashed", "fix": "Report it", "since": 30, "resolvedAt": 40}]}
        """)
        let n = Inbox.needs(questions(asked), threads: threads, seen: [:], board: b, now: now)
        #expect(n.questions.map(\.id) == ["5", "1"], "the one an agent is stopped on comes first")
        #expect(n.alerts.map(\.id) == ["memory"], "only open urgent alerts; the rest are on the Mac tab")
        #expect(n.handoffs.map(\.id) == ["h3", "h1"], "nobody took these, oldest first")
        #expect(n.notes.map(\.message.text) == ["Deployed."])
        #expect(n.count == 6, "decisions are there to look over, not counted")
    }

    // MARK: Agents

    var team: [AgentGroup] {
        AgentTree.groups(RulesTests.threads("""
        {"threads": [
          {"agent": "web", "to": "web", "session": "s1", "agentId": "main", "reach": "listening", "last": 50, "messages": [], "about": {"title": "Checkout redesign", "project": "shop"}},
          {"agent": "web", "label": "tests", "to": "web/tests#a1", "session": "s1", "agentId": "a1", "reach": "working", "last": 60, "messages": []},
          {"agent": "web", "label": "Explore", "to": "web/Explore#b2", "session": "s1", "agentId": "b2", "reach": "ended", "alive": false, "last": 40, "messages": []},
          {"agent": "docs", "to": "docs", "session": "s2", "agentId": "main", "reach": "ended", "alive": false, "last": 30, "messages": []},
          {"agent": "api", "to": "api", "session": "s3", "agentId": "main", "reach": "working", "last": 20, "messages": [], "task": {"name": "search", "text": "Reindexing", "state": "doing", "at": 1}}
        ]}
        """))
    }

    @Test func endedSessionsFoldUnderEarlier() {
        let (now, earlier) = Inbox.agentGroups(team, show: .all, search: "")
        #expect(now.map(\.name) == ["web", "api"])
        #expect(earlier.map(\.name) == ["docs"])
        #expect(now[0].subs.count == 2, "a live session keeps its finished subagents")
    }

    @Test func filteringByStateKeepsTheSessionAndOnlyMatchingSubagents() {
        let working = Inbox.agentGroups(team, show: .working, search: "").now
        #expect(working.map(\.name) == ["web", "api"])
        #expect(working[0].subs.map(\.to) == ["web/tests#a1"])
        let ended = Inbox.agentGroups(team, show: .ended, search: "")
        #expect(ended.now.map(\.name) == ["web", "docs"], "asking for ended ones shows them, not folded")
        #expect(ended.earlier.isEmpty)
        #expect(Inbox.agentGroups(team, show: .listening, search: "").now.map(\.name) == ["web"])
    }

    @Test func searchMatchesNameProjectAndTask() {
        #expect(Inbox.agentGroups(team, show: .all, search: "shop").now.map(\.name) == ["web"])
        #expect(Inbox.agentGroups(team, show: .all, search: "reindex").now.map(\.name) == ["api"])
        #expect(Inbox.agentGroups(team, show: .all, search: "DOCS").earlier.map(\.name) == ["docs"])
        #expect(Inbox.agentGroups(team, show: .all, search: "nothing like it").now.isEmpty)
    }

    @Test func anAgentsOwnPostsAndJobsAreFoundBySessionOrLabel() {
        let ts = team.flatMap { ($0.main.map { [$0] } ?? []) + $0.subs }
        let web = ts.first { $0.to == "web" }!, tests = ts.first { $0.to == "web/tests#a1" }!
        let posts = try! JSONDecoder().decode([ProgressPost].self, from: Data("""
        [{"at": 1, "who": "web", "state": "doing", "text": "old"},
         {"at": 3, "who": "web", "state": "doing", "text": "new"},
         {"at": 2, "who": "web", "label": "tests", "state": "doing", "text": "tests post"},
         {"at": 4, "who": "api", "state": "doing", "text": "not mine"}]
        """.utf8))
        #expect(Describe.posts(web, posts).map(\.text) == ["new", "old"])
        #expect(Describe.posts(tests, posts).map(\.text) == ["tests post"])
        let b = board(#"{"jobs": [{"id": 1, "who": "web", "label": "tests", "res": ["test"], "state": "running"}, {"id": 2, "who": "web", "res": ["sim"], "state": "running"}]}"#)
        #expect(Describe.myJobs(tests, board: b).map(\.id) == [1])
        #expect(Describe.myJobs(web, board: b).map(\.id) == [2])
    }

    // MARK: Jobs

    let busy = """
    {"jobs": [
      {"id": 1, "state": "running", "who": "ios", "res": ["sim", "xcode-build"], "started": 10, "endsAt": 500},
      {"id": 2, "state": "waiting", "who": "web", "res": ["sim"], "place": 2, "queued": 30},
      {"id": 3, "state": "waiting", "who": "api", "res": ["sim"], "place": 1, "queued": 40},
      {"id": 4, "state": "running", "who": "docs", "res": ["files:src/web.mjs"], "started": 5},
      {"id": 5, "state": "waiting", "who": "web", "res": ["files:src/web.mjs", "files:app/Phone/Views/*.swift"], "place": 1},
      {"id": 6, "state": "running", "who": "api", "res": ["deploy"], "started": 20, "endsAt": 900}
    ],
     "later": [{"id": "l9", "state": "scheduled", "who": "web", "res": ["test"], "at": 9}]}
    """

    @Test func eachResourceHasItsLineTheLongestFirstAndFileLocksApart() {
        let qs = Jobs.queues(board(busy))
        #expect(qs.map(\.res) == ["sim", "deploy", "xcode-build"])
        #expect(qs[0].holders.map(\.id) == [1])
        #expect(qs[0].waiting.map(\.id) == [3, 2], "by place, next first")
        #expect(qs[0].clearsAt == nil, "with people waiting it isn't about to be free")
        #expect(qs[1].clearsAt == 900)
        #expect(Jobs.free(board(busy)) == ["test", "playwright", "heavy"])
        #expect(Jobs.locks(board(busy)).map(\.id) == [4, 5], "held first, then waiting")
    }

    @Test func fileLocksAreNamedTheWayThePageNamesThem() {
        #expect(Jobs.fileName("files:src/web.mjs") == "web.mjs")
        #expect(Jobs.fileName("files:app/Phone/Views/*.swift") == "Views/*.swift")
        #expect(Jobs.fileName("files:**/*") == "Every file")
        let lock = board(busy).jobs.first { $0.id == 5 }!
        #expect(Jobs.files(lock) == "web.mjs and 1 more")
    }

    @Test func aWaitingJobSaysWhatItsBehindWhyItsPlaceAndWhenItStarts() throws {
        let extra = try JSONDecoder().decode(Jobs.Extra.self, from: Data("""
        {"jobs": [{"id": 9, "family": "line", "startsText": "about 3 min",
                   "moves": [{"dir": "up", "amount": "1 place", "label": "quick job", "reason": "it's a short job (about 2 min)"}, {"dir": "down", "reason": null}]},
                  {"id": 10, "family": "memory", "startsText": "unknown"},
                  {"id": 11, "idleMs": 1500000}],
         "caps": [{"who": "api", "prio": "low", "by": "you"}]}
        """.utf8))
        let job = board(#"{"jobs": [{"id": 9, "state": "waiting", "who": "web", "res": ["sim"], "place": 1, "waitingFor": "ios's archive to finish."}]}"#).jobs[0]
        let why = Jobs.whyWaiting(job, extra.detail(9), now: now)
        #expect(why == ["Waiting for ios's archive to finish.", "Only one agent can use the iPhone simulator at a time.",
                        "Moved ahead because it's a short job (about 2 min).", "Should start in about 3 min."])
        let onMac = board(#"{"jobs": [{"id": 10, "state": "waiting", "who": "web", "res": ["sim"], "blocked": "memory is low"}]}"#).jobs[0]
        #expect(Jobs.whyWaiting(onMac, extra.detail(10), now: now) == ["Memory is low."], "a wait on the Mac isn't about taking turns")
        #expect(Jobs.quiet(extra.detail(11))?.hasPrefix("It hasn't done anything for 25 min.") == true)
        #expect(Jobs.quiet(extra.detail(9)) == nil)
        #expect(extra.caps?.compactMap(\.value).map(\.who) == ["api"])
    }

    @Test func aRunForLaterCancelsByItsIdAndAHoldTheMacCanLiftSaysNoCommand() {
        let b = board(busy)
        #expect(Jobs.cancelPath(b.later[0]) == "/api/later/l9/cancel")
        let h = board(#"{"jobs": [], "halt": {"at": 1, "reason": "disk swap", "by": "the person"}}"#).halt!
        #expect(Jobs.haltDetail(h, canLift: true) == "Set by you: disk swap. Running jobs go on.")
        #expect(Jobs.haltDetail(h).contains("dibs halt off"))
        #expect(Jobs.holdSpans.last?.span == nil, "until lifted is offered, and needs a reason")
    }
}
