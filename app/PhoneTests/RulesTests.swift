import Foundation
import Testing

// The rules behind the phone's screens: what needs the person and in what order, who an
// agent is (a session or one of its subagents), what each pairing may do, and the jobs.
@Suite("Phone rules")
struct RulesTests {
    static func threads(_ json: String) -> [AgentThread] {
        (try! JSONDecoder().decode(ThreadList.self, from: Data(json.utf8))).threads
    }

    let questions = try! JSONDecoder().decode(QuestionList.self, from: Data("""
    {"questions": [
      {"id": 1, "who": "api", "text": "Rotate the key?", "oneWay": true, "asked": 100, "state": "open"},
      {"id": 2, "who": "ios", "text": "Sign in to App Store Connect", "needsYou": "sign in in Safari", "oneWay": true, "waiting": true, "asked": 300, "state": "open"},
      {"id": 3, "who": "web", "text": "Blue or green?", "oneWay": false, "asked": 50, "state": "open"}
    ]}
    """.utf8))

    @Test func theInboxPutsAQuestionAnAgentIsStoppedOnFirstThenOthersThenNotes() {
        let ts = Self.threads("""
        {"threads": [{"agent": "web", "to": "web", "unread": 1, "last": 400, "messages": [
          {"id": "n1", "at": 400, "from": "agent", "kind": "note", "text": "Deployed."}]}]}
        """)
        let ids = Inbox.items(questions, threads: ts, seen: [:]).map(\.id)
        #expect(ids == ["q-2", "q-1", "n-web-n1"])
        // Opened on the phone: the note stops counting.
        #expect(Inbox.items(questions, threads: ts, seen: ["web": 400]).map(\.id) == ["q-2", "q-1"])
    }

    @Test func aSubagentIsNamedByItsOwnNameAndItsSession() {
        let who = Inbox.who("web-app/general-purpose#a5d81d")
        #expect(who.name == "general-purpose")
        #expect(who.parent == "web-app")
        #expect(who.tag == "a5d8")
        #expect(who.spoken == "general-purpose, subagent of web-app")
        let main = Inbox.who("web-app")
        #expect(main.parent == nil && !main.isSub)
        #expect(Inbox.who("desk", desk: "desk").name == "dibs")
    }

    @Test func subagentsGoUnderTheMainAgentOfTheirSessionEvenWhenTwoSessionsShareAName() {
        let groups = AgentTree.groups(Self.threads("""
        {"threads": [
          {"agent": "web", "to": "web", "session": "s1", "agentId": "main", "last": 10, "messages": []},
          {"agent": "web", "to": "web", "session": "s2", "agentId": "main", "last": 30, "messages": []},
          {"agent": "web", "label": "tests", "to": "web/tests#aa11", "session": "s1", "agentId": "aa11", "last": 50, "messages": []},
          {"agent": "web", "label": "review", "to": "web/review#bb22", "session": "s1", "agentId": "bb22", "last": 20, "messages": []},
          {"agent": "ios", "label": "Explore", "to": "ios/Explore#cc33", "session": "s9", "agentId": "cc33", "last": 40, "messages": []},
          {"agent": "desk", "to": "desk", "desk": true, "last": 1, "messages": []}
        ]}
        """), desk: "desk")
        #expect(groups.map(\.id) == ["a:desk", "s:s1", "s:s9", "s:s2"])
        #expect(groups[1].subs.map(\.to) == ["web/tests#aa11", "web/review#bb22"])
        #expect(groups[1].last == 50)
        // A subagent whose main agent has no thread is headed by that name, with nothing to open.
        #expect(groups[2].main == nil && groups[2].name == "ios")
        #expect(AgentTree.ownName(groups[1].subs[0]) == "tests")
    }

    @Test func fromADibsThatSendsNoSessionASubagentGoesUnderTheMainAgentOfItsName() {
        let groups = AgentTree.groups(Self.threads("""
        {"threads": [
          {"agent": "web", "to": "web", "last": 5, "messages": []},
          {"agent": "web", "label": "tests", "to": "web/tests", "last": 6, "messages": []}
        ]}
        """))
        #expect(groups.count == 1)
        #expect(groups[0].subs.map(\.to) == ["web/tests"])
    }

    @Test func handlesInAListOfAgentsNestUnderTheirSession() {
        let out = ["api", "web/tests#a1", "web", "ios/x#b2"].nestedBy { $0 }
        #expect(out == ["api", "web", "web/tests#a1", "ios/x#b2"])
    }

    @Test func whatAPairingMayDo() {
        #expect(Level.of(canAct: false, canTalk: false, hasKey: false) == .look)
        #expect(Level.of(canAct: true, canTalk: false, hasKey: false) == .act)
        // The Mac says it may talk, but the phone made no talking key at pairing: it can only act.
        #expect(Level.of(canAct: true, canTalk: true, hasKey: false) == .act)
        #expect(Level.of(canAct: true, canTalk: true, hasKey: true) == .talk)
        // It may answer and message, and the Mac refuses it jobs: no buttons that would only be turned down.
        #expect(Level.of(canAct: false, canTalk: true, hasKey: true) == .reply)
        #expect(Level.reply.canTalk && !Level.reply.canAct && !Level.reply.marksRead && Level.reply.limit == nil)
        #expect(Level.reply.actCommand == "dibs pair --remote --allow-talk", "pairing again for jobs keeps its messages")
        #expect(Level.look.actCommand == "dibs pair --remote --allow-actions" && Level.act.actCommand == nil && Level.talk.actCommand == nil)
        #expect(Level.talk.title.contains("change jobs"), "acting is said, not implied")
        // Marking a thread read needs actions, never Face ID: a look-only phone keeps it to itself.
        #expect(!Level.look.marksRead)
        #expect(Level.act.marksRead && Level.talk.marksRead)
        #expect(Level.talk.limit == nil)
        #expect(Level.act.limitCommand?.contains("--allow-talk") == true, "the fix is a command to copy, not words in the sentence")
    }

    let board = try! JSONDecoder().decode(PageBoard.self, from: Data("""
    {"name": "Studio Mac", "canAct": true, "canTalk": false,
     "halt": {"at": 1, "until": null, "reason": "disk swap", "by": "the person via dibs app on iPhone (remote 1a2b3c4d)"},
     "jobs": [
      {"id": 3, "state": "waiting", "who": "web", "res": ["sim"], "place": 2, "prio": "normal"},
      {"id": 1, "state": "paused", "who": "api", "res": ["heavy"], "started": 10, "prio": "low"},
      {"id": 2, "state": "running", "who": "ios", "res": ["xcode-build", "sim"], "started": 20, "prio": "urgent"},
      {"id": 4, "state": "waiting", "who": "docs", "res": ["deploy"], "place": 1, "prio": "normal"},
      {"id": "broken"}
     ],
     "handoffs": [{"id": "h1", "title": "Changelog", "from": "api", "state": "open"}]}
    """.utf8))

    @Test func theBoardDecodesThePagesShapeAndSkipsAJobItCantRead() {
        #expect(board.name == "Studio Mac")
        #expect(board.jobs.count == 4)
        #expect(board.handoffs.first?.title == "Changelog")
        #expect(Jobs.running(board).map(\.id) == [2, 1])
        #expect(Jobs.waiting(board).map(\.id) == [4, 3])
        #expect(Jobs.resources(["xcode-build", "sim"]) == "Xcode builds and Simulator")
    }

    @Test func aHaltSaysUntilWhenAndWhoSetItInThePersonsWords() {
        let h = board.halt!
        #expect(Jobs.haltLine(h) == "New jobs are on hold until it's lifted")
        #expect(Jobs.haltDetail(h).hasPrefix("Set by you: disk swap."))
    }

    @Test func jobActionsMatchTheJobAndAStopChecksTheStateThePersonSaw() {
        let running = board.jobs.first { $0.id == 2 }!, waiting = board.jobs.first { $0.id == 3 }!, paused = board.jobs.first { $0.id == 1 }!
        #expect(Jobs.actions(running) == [.normal, .last, .pause, .stop])
        #expect(Jobs.actions(paused) == [.first, .normal, .resume, .stop])
        #expect(Jobs.actions(waiting) == [.first, .last, .stop])
        #expect(Jobs.Action.stop.call(waiting).path == "/api/jobs/3/stop")
        #expect(Jobs.Action.stop.call(waiting).body.text == #"{"expect":"waiting"}"#)
        #expect(Jobs.Action.stop.call(running).body.text == #"{"expect":"running"}"#)
        #expect(Jobs.Action.first.call(waiting).body.text == #"{"prio":"urgent"}"#)
        #expect(Jobs.stopWarning(running).contains("can't be undone"))
    }
}
