import Foundation
import Testing

// How the phone describes an agent and the Mac's jobs: what an agent is for and is doing,
// its task and jobs; what's booked to run and what ran today.
@Suite("Describing agents and jobs")
struct DescribeTests {
    let now = Date(ms: 10_000_000)

    func thread(_ json: String) -> AgentThread { RulesTests.threads(#"{"threads": [\#(json)]}"#)[0] }
    func board(_ json: String) -> PageBoard { try! JSONDecoder().decode(PageBoard.self, from: Data(json.utf8)) }

    @Test func aMainAgentSaysWhatItsForWhereAndHowLongAndWhatItsDoingWhileItWorks() {
        let t = thread("""
        {"agent": "web", "to": "web", "agentId": "main", "reach": "working", "last": 1, "messages": [],
         "about": {"title": "Safari login fix", "project": "web-app", "branch": "fix-login", "model": "Opus 5.5", "started": \(10_000_000 - 134 * 60_000),
                   "now": {"text": "Run the login tests", "at": 9990000}}}
        """)
        #expect(Describe.headline(t) == "Safari login fix")
        #expect(Describe.facts(t, now: now) == "web-app on fix-login · Opus 5.5 · up 2h 14m")
        #expect(Describe.now(t)?.text == "Run the login tests")
        var idle = t
        idle.reachRaw = "idle"
        #expect(Describe.now(idle) == nil, "an idle agent's last tool call isn't what it's doing")
    }

    @Test func aSubagentSaysItsBriefAndWhatItsKindMayDo() {
        let t = thread("""
        {"agent": "web", "label": "Explore", "to": "web/Explore#aa11", "agentId": "aa11", "reach": "working", "last": 1, "messages": [],
         "about": {"kind": "Explore", "brief": "Find the click handler", "asked": "Find where..."}}
        """)
        #expect(Describe.headline(t) == "Find the click handler")
        #expect(AgentAbout.kindLine(t.about?.kind) == "Explorer: searches the code, changes nothing")
        #expect(AgentAbout.kindLine("my-plugin:code-reviewer") == "Code reviewer agent")
    }

    @Test func withNoTitleTheFirstLineOfWhatItWasAskedStandsIn() {
        let t = thread(#"{"agent": "a", "to": "a", "last": 1, "messages": [], "about": {"asked": "Fix the login page so the button works on Safari and Chrome and every phone we support\nthen deploy"}}"#)
        #expect(Describe.headline(t) == "Fix the login page so the button works on Safari and Chrome and every phone we support...")
        #expect(Describe.headline(thread(#"{"agent": "a", "to": "a", "last": 1, "messages": []}"#)) == nil, "older dibs: nothing to say, no line")
    }

    @Test func aLateTaskSaysSoAndOneClosedLongAgoIsGone() {
        let late = thread(#"{"agent": "a", "to": "a", "last": 1, "messages": [], "task": {"name": "split", "text": "migration written", "state": "overdue", "at": 9000000, "eta": 9500000}}"#)
        #expect(Describe.task(late, now: now)?.late == true)
        #expect(Describe.task(late, now: now)?.due?.hasSuffix(", late") == true)
        let old = thread(#"{"agent": "a", "to": "a", "last": 1, "messages": [], "task": {"name": "x", "text": "shipped", "state": "done", "at": 1000}}"#)
        #expect(Describe.task(old, now: now) == nil)
    }

    @Test func anAgentsJobsAreItsOwnNotItsSubagents() {
        let b = board("""
        {"jobs": [{"id": 1, "state": "running", "who": "web", "res": ["test"], "started": \(10_000_000 - 180_000)},
                  {"id": 2, "state": "waiting", "who": "web", "label": "tests", "res": ["sim"], "place": 2},
                  {"id": 3, "state": "running", "who": "ios", "res": ["deploy"]}]}
        """)
        let main = thread(#"{"agent": "web", "to": "web", "agentId": "main", "last": 1, "messages": []}"#)
        let sub = thread(#"{"agent": "web", "label": "tests", "to": "web/tests", "agentId": "aa", "last": 1, "messages": []}"#)
        #expect(Describe.jobs(main, board: b, now: now) == ["Running tests for 3m"])
        #expect(Describe.jobs(sub, board: b, now: now) == ["Waiting for the simulator, 2nd in line"])
    }

    @Test func aRunBookedEveryNightIsOneRowWithHowManyMore() {
        let b = board("""
        {"jobs": [], "later": [
          {"id": "l2", "state": "scheduled", "who": "a", "res": ["heavy"], "purpose": "nightly sweep", "at": 2000},
          {"id": "l1", "state": "scheduled", "who": "a", "res": ["heavy"], "purpose": "nightly sweep", "at": 1000},
          {"id": "l3", "state": "scheduled", "who": "b", "res": ["deploy"], "purpose": "ship docs", "at": 1500},
          {"id": "l4", "state": "done", "who": "a", "res": ["heavy"], "purpose": "nightly sweep", "at": 500}],
         "recent": [{"id": 9, "who": "a", "res": ["test"], "purpose": "login tests", "code": 3, "ms": 12000, "at": 1}]}
        """)
        #expect(Jobs.upcoming(b).map { [$0.next.id, "\($0.more)"] } == [["l1", "1"], ["l3", "0"]])
        #expect(Jobs.ended(b.recent[0]) == "Failed after 12s (exit 3)")
    }

    @Test func atWorkListsBusyAgentsAndWhatEachIsDoingNotTheIdleOrFinished() {
        let ts = RulesTests.threads("""
        {"threads": [
          {"agent": "web", "to": "web", "agentId": "main", "reach": "working", "last": 5, "messages": [], "about": {"title": "Login fix", "now": {"text": "Run the login tests", "at": 9}}},
          {"agent": "web", "label": "Explore", "to": "web/Explore#aa11", "agentId": "aa11", "reach": "working", "last": 8, "messages": [], "about": {"brief": "Find the handler", "finished": true}},
          {"agent": "ios", "to": "ios", "agentId": "main", "reach": "listening", "last": 7, "messages": [], "task": {"name": "ship", "text": "build 4 uploading", "state": "open", "at": 9000000}},
          {"agent": "docs", "to": "docs", "agentId": "main", "reach": "listening", "last": 9, "messages": []},
          {"agent": "old", "to": "old", "agentId": "main", "alive": false, "reach": "ended", "last": 10, "messages": []}
        ]}
        """)
        let busy = Inbox.atWork(AgentTree.groups(ts), now: now)
        #expect(busy.map(\.to) == ["web", "ios"], "a finished subagent, a listener with nothing open and an ended agent aren't at work")
        #expect(Inbox.doing(busy[0], board: nil, now: now) == "Run the login tests")
        #expect(Inbox.doing(busy[1], board: nil, now: now) == "build 4 uploading")
    }

    @Test func aFileLockIsntARunningJob() {
        let b = board("""
        {"jobs": [{"id": 1, "state": "running", "who": "web", "res": ["files:src/a.swift"]},
                  {"id": 2, "state": "waiting", "who": "ios", "res": ["files:src/a.swift"], "place": 1},
                  {"id": 3, "state": "running", "who": "ios", "res": ["sim"]}]}
        """)
        #expect(Jobs.running(b).map(\.id) == [3], "an agent editing a file isn't a job on the bar")
        #expect(Jobs.waiting(b).isEmpty)
    }

    @Test func underABubbleTheStatusIsAWordOrTwo() {
        #expect(Reach.shortWords(state: "delivered", reach: .listening) == "Delivered")
        #expect(Reach.shortWords(state: "queued", reach: .listening) == "Sending")
        #expect(Reach.shortWords(state: "queued", reach: .working) == "Waits for its next step")
        #expect(Reach.shortWords(state: "queued", reach: .ended) == "Not delivered: not running")
    }

    @Test func awayAWhileTheInboxSaysWhatGotDoneWhatBrokeAndWhoWrote() {
        let since = Date(ms: 5_000_000)
        let ts = RulesTests.threads("""
        {"threads": [
          {"agent": "ios", "to": "ios", "agentId": "main", "last": 9000000, "messages": [
             {"id": "m1", "at": 6000000, "from": "agent", "kind": "note", "text": "Uploaded"},
             {"id": "m2", "at": 4000000, "from": "agent", "kind": "note", "text": "Before you left"}],
           "task": {"name": "release-2.4", "text": "on TestFlight", "state": "done", "at": 7000000}},
          {"agent": "web", "to": "web", "agentId": "main", "last": 1, "messages": [],
           "task": {"name": "old", "text": "done long ago", "state": "done", "at": 1000}}
        ]}
        """)
        let b = board("""
        {"jobs": [], "recent": [{"id": 1, "who": "ios", "res": ["xcode-build"], "purpose": "Archive build 214", "code": 1, "ms": 1000, "at": 6500000},
                                {"id": 2, "who": "web", "res": ["test"], "purpose": "npm test", "code": 0, "ms": 1000, "at": 6600000}]}
        """)
        let c = CatchUp.summary(since: since, threads: ts, decisions: [], board: b, now: now)
        #expect(c?.lines.map(\.text) == ["1 task done: release-2.4", "1 run failed: Archive build 214", "1 run finished fine", "1 note from one agent"])
        #expect(CatchUp.summary(since: now.addingTimeInterval(-60), threads: ts, decisions: [], board: b, now: now) == nil, "back after a minute: nothing to catch up on")
    }
}
