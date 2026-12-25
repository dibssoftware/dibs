import Foundation
import Testing

// The clarity rebuild's rules: one red number for what needs the person, each agent described by
// its work in plain words (never a tool call), conversations whose rows each look like one kind
// of thing, and the reading, layout and keyboard rules the iPad and the viewers follow.
@Suite("Agents' work, the Inbox and rich messages")
struct ClarityTests {
    let now = Date(ms: 10_000_000)
    let minute: Double = 60_000

    func thread(_ json: String) -> AgentThread { RulesTests.threads(#"{"threads": [\#(json)]}"#)[0] }
    func threads(_ json: String) -> [AgentThread] { RulesTests.threads(#"{"threads": [\#(json)]}"#) }
    func board(_ json: String) -> PageBoard { try! JSONDecoder().decode(PageBoard.self, from: Data(json.utf8)) }
    func work(_ json: String) -> WorkList { try! JSONDecoder().decode(WorkList.self, from: Data(json.utf8)) }
    func questions(_ json: String) -> QuestionList { try! JSONDecoder().decode(QuestionList.self, from: Data(json.utf8)) }

    // MARK: The Inbox

    @Test func unreadNotesAndDecisionsNeverCountOnlyWhatTakesAPress() {
        let ts = threads("""
        {"agent": "web", "to": "web", "unread": 3, "last": 900, "messages": [
          {"id": "m1", "at": 100, "from": "agent", "kind": "note", "text": "Tests passed."},
          {"id": "m2", "at": 200, "from": "agent", "kind": "note", "text": "Deployed."},
          {"id": "q9", "at": 9999000, "from": "agent", "kind": "decided", "text": "Thursday?", "questionId": 9, "state": "decided", "answer": "yes"}]}
        """)
        let n = Inbox.needs(questions(#"{"questions": []}"#), threads: ts, seen: [:], board: nil, now: now)
        #expect(n.count == 0, "three unread notes and a decision: nothing for the person to press")
        #expect(n.isEmpty)
        #expect(n.decisions.count == 1, "decisions are kept for the conversation's pinned bar")
    }

    @Test func workNobodyClaimedIsInTheInboxOnceEvenWhenTheBoardAndWorkListBothHaveIt() {
        let b = board(#"{"jobs": [], "handoffs": [{"id": "h8", "title": "Check checkout", "from": "web", "state": "open", "at": 5}]}"#)
        let w = work("""
        {"items": [{"id": "w8", "title": "Check checkout", "state": "open", "from": "web", "createdAt": 5},
                   {"id": "w9", "title": "GG parser tests", "state": "open", "from": "poker", "createdAt": 9},
                   {"id": "w10", "title": "Claimed", "state": "claimed", "owner": "ios", "createdAt": 1},
                   {"id": "w11", "title": "Done", "state": "done", "owner": "ios", "createdAt": 1}]}
        """)
        #expect(Inbox.unclaimed(b, work: w).map(\.id) == ["h8", "w9"])
    }

    @Test func unvotedPollsAndNeedsYouNotesAreInTheInboxAndCountButQuestionsShowOnce() {
        let p = try! JSONDecoder().decode(PendingList.self, from: Data("""
        {"pending": [{"type": "question", "id": "q4", "who": "a", "at": 1, "text": "Ship?"},
                     {"type": "note", "id": "m40", "who": "web", "at": 3, "text": "Staging password expired"},
                     {"type": "poll", "id": "p3", "who": "poker", "at": 2, "text": "Sort by?", "poll": {"id": "p3", "options": ["A", "B"], "votes": {}}}],
         "count": 3}
        """.utf8))
        let n = Inbox.needs(questions(#"{"questions": []}"#), threads: [], seen: [:], board: nil, pending: p, now: now)
        #expect(n.pending.map(\.id) == ["m40", "p3"], "what only the person can do before an opinion; the question is left to /api/questions")
        #expect(n.count == 2)
        let ts = threads("""
        {"agent": "web", "to": "web", "last": 9, "messages": [
          {"id": "m40", "at": 3, "from": "agent", "kind": "note", "badge": "needs-you", "text": "Password expired"},
          {"id": "m41", "at": 4, "from": "agent", "kind": "note", "badge": "needs-you", "text": "done", "cleared": 5},
          {"id": "m42", "at": 5, "from": "agent", "kind": "poll", "text": "Which?", "poll": {"id": "p1", "options": ["A", "B"], "votes": {"A": ["person"]}}},
          {"id": "m43", "at": 6, "from": "agent", "kind": "poll", "text": "Which?", "poll": {"id": "p2", "options": ["A", "B"], "votes": {}}}]}
        """)
        #expect(Inbox.pending(nil, threads: ts).map(\.id) == ["m40", "p2"], "without the engine: an uncleared note and a poll not voted on")
    }

    // The Mac decides what needs the person (src/brief.mjs) and every screen shows that list: a failed
    // job, a handoff between agents and a note for information are on the board, never in the Inbox.
    @Test func withTheMacsBriefTheInboxIsExactlyItsList() {
        let brief = try! JSONDecoder().decode(Brief.self, from: Data("""
        {"now": 5, "needs": [
          {"kind": "question", "id": "q21", "who": "api", "text": "Drop the table?", "at": 1, "questionId": 21},
          {"kind": "ask", "id": "a0123456789", "who": "web", "at": 2, "all": [{"text": "Can I release it?", "then": "I'd say yes."}], "more": 1, "hears": true},
          {"kind": "note", "id": "m40", "who": "ios", "text": "Plug the phone in", "at": 3},
          {"kind": "disk", "id": "disk-2026-12-25", "who": null, "text": "This computer is almost full", "detail": "4.0 GB left. Free up about 6 GB.", "free": 4, "at": 4}],
         "threads": [], "strays": [], "finished": []}
        """.utf8))
        let b = board(#"{"jobs": [], "handoffs": [{"id": "h8", "title": "Check checkout", "from": "web", "state": "open", "at": 5}], "alerts": [{"id": "wait:#1", "cause": "wait", "level": "urgent", "title": "t", "fix": "f", "since": 1}]}"#)
        let qs = questions(#"{"questions": [{"id": 21, "agent": "api", "who": "api", "state": "open", "text": "Drop the table?", "oneWay": true, "asked": 1}, {"id": 22, "agent": "api", "who": "api", "state": "open", "text": "Later?", "oneWay": true, "asked": 1}]}"#)
        let p = try! JSONDecoder().decode(PendingList.self, from: Data(#"{"pending": [{"type": "note", "id": "m40", "who": "ios", "at": 3, "text": "Plug the phone in"}, {"type": "note", "id": "m41", "who": "ios", "at": 3, "text": "Hidden"}], "count": 2}"#.utf8))
        let n = Inbox.needs(qs, threads: [], seen: [:], board: b, pending: p, brief: brief, now: now)
        #expect(n.count == brief.needs.count)
        #expect(n.questions.map(\.id) == ["21"] && n.pending.map(\.id) == ["m40"] && n.handoffs.isEmpty)
        #expect(n.asks.first?.text == "Can I release it? I'd say yes.\nAnd 1 more question in its thread." && n.asks.first?.hears == true)
        #expect(n.alerts.map(\.id) == ["disk-2026-12-25"] && n.alerts[0].fix == "4.0 GB left. Free up about 6 GB.")
        #expect(Inbox.needs(qs, threads: [], seen: [:], board: b, pending: p, now: now).count == 6, "a dibs without it: worked out here, as before")
    }

    @Test func aDesktopWrapUpAskIsInTheInboxReadOnlyAndCounts() {
        let w = work("""
        {"agents": [{"to": "desk-1", "needs": [{"kind": "ask", "text": "Keep 20%?", "options": ["Keep", "Drop"], "from": "wrapup"},
                                               {"kind": "question", "id": "4", "text": "answered through the question list"}]}]}
        """)
        let n = Inbox.needs(questions(#"{"questions": []}"#), threads: [], seen: [:], board: nil, work: w, now: now)
        #expect(n.asks == [Inbox.Ask(to: "desk-1", text: "Keep 20%?", options: ["Keep", "Drop"])])
        #expect(n.count == 1, "the person has to act, in that app; a question kind comes from /api/questions, not twice")
        #expect(n.rows.map(\.id) == ["k-desk-1|Keep 20%?"])
    }

    @Test func aQuestionRowShowsTwoAnswersOrTheRecommendedOneAndMore() {
        let qs = questions("""
        {"questions": [
          {"id": 1, "who": "a", "text": "Ship?", "options": ["Don't ship", "Ship build 214"], "recommend": "Ship build 214", "oneWay": true, "asked": 1, "state": "open"},
          {"id": 2, "who": "a", "text": "Which?", "options": ["A", "B", "C"], "recommend": "B", "oneWay": true, "asked": 1, "state": "open"},
          {"id": 3, "who": "a", "text": "Which?", "options": ["A", "B", "C"], "oneWay": true, "asked": 1, "state": "open"}]}
        """).questions
        #expect(Inbox.inline(qs[0]).shown == ["Ship build 214", "Don't ship"], "the recommended one first, filled")
        #expect(Inbox.inline(qs[0]).more == false)
        #expect(Inbox.inline(qs[1]).shown == ["B"])
        #expect(Inbox.inline(qs[1]).more, "three or more: the recommended one and More answers")
        #expect(Inbox.inline(qs[2]).shown == ["A"], "with no recommendation, the first stands in")
    }

    @Test func aPhoneThatCantReplySaysSoWithoutACommandInTheSentence() {
        for level in [Level.look, .act] {
            #expect(level.limit == "This phone can read but not reply.")
            #expect(level.limit?.contains("dibs") == false)
            #expect(level.limitCommand == "dibs pair --remote --allow-talk")
        }
        #expect(Level.talk.limit == nil && Level.talk.limitCommand == nil)
        #expect(!Jobs.haltDetail(PageBoard.Halt(at: 1, until: nil, reason: "disk swap", by: "the person")).contains("dibs halt"))
    }

    // MARK: An agent's work

    @Test func needsYouOutranksBlockedWhichOutranksNow() {
        let w = work("""
        {"agents": [{"to": "poker", "for": {"text": "Poker hand tracker", "from": "title"}, "state": "working",
          "needs": [{"kind": "question", "id": "41", "text": "Sign in to App Store Connect"}],
          "blocked": {"text": "Waiting for the simulator, 2nd in line", "from": "line"},
          "now": {"text": "Parsing hand histories", "from": "plan", "at": 9990000},
          "plan": {"items": [{"text": "a", "status": "completed"}, {"text": "b", "status": "completed"}, {"text": "c", "status": "done"},
                             {"text": "d", "status": "in_progress"}, {"text": "e", "status": "pending"}]}}]}
        """)
        let t = thread(#"{"agent": "poker", "to": "poker", "reach": "working", "last": 9990000, "messages": []}"#)
        var a = Picture.of(t, work: w.agent("poker"), now: now)
        #expect(a.forText == "Poker hand tracker")
        #expect(Picture.line2(a) == Picture.Line(text: "Needs you: sign in to App Store Connect", tone: .needs))
        a.needs = nil
        #expect(Picture.line2(a) == Picture.Line(text: "Waiting for the simulator, 2nd in line", tone: .blocked))
        a.blocked = nil
        #expect(Picture.line2(a) == Picture.Line(text: "Parsing hand histories", tone: .plain, trail: "3 of 5"))
        #expect(Picture.line2(a)?.full == "Parsing hand histories · 3 of 5")
        #expect(a.plan?.items.map(\.status) == ["done", "done", "done", "doing", "todo"], "every tool's words map to done, doing and todo")
    }

    @Test func theShippedAgentsShapeReadsAndASilentSessionStillGetsARow() {
        let w = work("""
        {"now": 1, "agents": [
          {"to": "poker", "for": {"text": "Poker hand tracker"}, "state": "working", "unread": 3, "last": 9990000,
           "needs": [{"kind": "ask", "text": "Pick a deploy target", "options": ["Staging", "Prod"], "from": "wrapup"}],
           "plan": {"done": 3, "total": 3, "finished": true, "items": [{"text": "a", "status": "done", "active": "Doing a"}]},
           "details": {"lastStep": {"text": "Editing parser.ts", "at": 9990000}, "asked": "Build the tracker", "jobs": [26571]}},
          {"to": "poker/77ab", "parent": "poker", "state": "working"},
          {"to": "silent", "for": {"text": "Release checklist", "from": "prompt"}, "state": "ready", "last": 9000000}]}
        """)
        let t = thread(#"{"agent": "poker", "to": "poker", "reach": "working", "last": 1, "messages": []}"#)
        let (list, _) = Picture.list([t], work: w, now: now)
        #expect(list.map(\.to) == ["poker", "silent"], "a helper isn't a row; a session that never wrote still is")
        let p = list[0]
        #expect(p.needs == "Pick a deploy target" && p.needsQuestion == nil, "a desktop wrap-up's ask is answered in that app, not here")
        #expect(p.plan == nil, "a finished plan isn't 3 of 3")
        #expect(p.unread == 3 && p.lastStep == "Editing parser.ts" && p.asked == "Build the tracker")
        #expect(list[1].forText == "Release checklist" && list[1].state == .ready)
    }

    @Test func withoutTheEngineNowIsTheRunningJobsPurposeNeverALastToolCall() {
        let t = thread("""
        {"agent": "ios", "to": "ios", "reach": "working", "last": 9990000, "messages": [],
         "about": {"title": "Ship build 214", "now": {"text": "Reading Lists.swift", "at": 9999000}}}
        """)
        #expect(Picture.of(t, work: nil, now: now).now == nil, "'Reading Lists.swift' is a tool call, not what it's doing")
        #expect(Picture.of(t, work: nil, now: now).lastStep == "Reading Lists.swift", "it moves to Details as the last step")
        let b = board(#"{"jobs": [{"id": 7, "state": "running", "who": "ios", "res": ["xcode-build"], "purpose": "Archive build 214 for TestFlight", "started": 9900000}]}"#)
        let a = Picture.of(t, work: nil, board: b, now: now)
        #expect(a.now == "Archive build 214 for TestFlight")
        #expect(a.nowJob == 7, "the bar's countdown belongs to this job")
    }

    @Test func theEnginesNullIsFinalTheAppDoesntGuessOverIt() {
        let w = work(#"{"agents": [{"to": "api", "state": "ready", "blocked": null, "now": null}]}"#)
        let t = thread(#"{"agent": "api", "to": "api", "reach": "listening", "last": 1, "messages": []}"#)
        let b = board(#"{"jobs": [{"id": 4, "state": "paused", "who": "api", "res": ["heavy"], "purpose": "Reindex", "paused": "paused for ios"}]}"#)
        #expect(Picture.of(t, work: w.agent("api"), board: b, now: now).blocked == nil)
        #expect(Picture.of(t, work: nil, board: b, now: now).blocked == "Paused for ios", "without the engine, its paused job blocks it")
    }

    @Test func withoutTheEngineItsOwnJobWaitingInLineBlocksIt() {
        let t = thread(#"{"agent": "web", "to": "web", "reach": "working", "last": 9990000, "messages": []}"#)
        let b = board(#"{"jobs": [{"id": 8, "state": "waiting", "who": "web", "res": ["sim"], "purpose": "Screenshots", "place": 2}]}"#)
        #expect(Picture.of(t, work: nil, board: b, now: now).blocked == "Waiting for the simulator, 2nd in line")
    }

    @Test func workingTwentyMinutesWithNothingToSaySaysThatInGray() {
        let t = thread(#"{"agent": "a", "to": "a", "reach": "working", "last": \#(10_000_000 - 25 * minute), "messages": []}"#)
        let a = Picture.of(t, work: nil, now: now)
        #expect(Picture.line2(a) == Picture.Line(text: "No update for 25 min", tone: .quiet))
        let fresh = thread(#"{"agent": "a", "to": "a", "reach": "working", "last": \#(10_000_000 - 5 * minute), "messages": []}"#)
        #expect(Picture.line2(Picture.of(fresh, work: nil, now: now)) == nil, "five minutes in, there's nothing to say yet")
    }

    @Test func anIdleAgentShowsItsLatestLineThenItsNewestResultUnder() {
        let t = thread("""
        {"agent": "a", "to": "a", "reach": "idle", "last": 9000000, "messages": [
          {"id": "m1", "at": 9000000, "from": "agent", "kind": "note", "text": "Two flaky tests passed on the retry. I opened an issue for each."}]}
        """)
        let b = board(#"{"jobs": [], "recent": [{"id": 3, "who": "a", "res": ["test"], "purpose": "Full test suite", "code": 1, "ms": 180000, "at": 8000000}]}"#)
        let a = Picture.of(t, work: nil, board: b, now: now)
        #expect(Picture.line2(a) == Picture.Line(text: "Two flaky tests passed on the retry.", tone: .quiet))
        #expect(Picture.line3(a) == Picture.Line(text: "Full test suite: failed after 3 min", tone: .failed))
    }

    @Test func line3IsHiddenWhenItWouldSayLine2Again() {
        let t = thread(#"{"agent": "a", "to": "a", "reach": "idle", "last": 9000000, "messages": [{"id": "m1", "at": 9000000, "from": "agent", "kind": "note", "text": "Deployed."}]}"#)
        let a = Picture.of(t, work: nil, now: now)
        #expect(Picture.line2(a)?.text == "Deployed.")
        #expect(Picture.line3(a) == nil)
    }

    @Test func aFinishedPlanOverAnHourOldIsntShownAsFiveOfFive() {
        let w = work(#"{"agents": [{"to": "a", "plan": {"at": \#(10_000_000 - 90 * minute), "items": [{"text": "x", "status": "done"}]}}]}"#)
        let t = thread(#"{"agent": "a", "to": "a", "reach": "working", "last": 1, "messages": []}"#)
        #expect(Picture.of(t, work: w.agent("a"), now: now).plan == nil)
        let recent = work(#"{"agents": [{"to": "a", "plan": {"at": \#(10_000_000 - 5 * minute), "items": [{"text": "x", "status": "done"}]}}]}"#)
        #expect(Picture.of(t, work: recent.agent("a"), now: now).plan.map(Picture.progress) == "All 1 done")
    }

    @Test func helpersFoldIntoTheirSessionAndAHelpersQuestionNeedsThePersonThere() {
        let ts = threads("""
        {"agent": "web", "to": "web", "session": "s", "agentId": "main", "reach": "listening", "last": 100, "messages": []},
        {"agent": "web", "label": "tests", "to": "web/tests#a1", "session": "s", "agentId": "a1", "reach": "working", "last": 300, "unread": 2, "messages": []},
        {"agent": "web", "label": "Explore", "to": "web/Explore#b2", "session": "s", "agentId": "b2", "reach": "working", "last": 200, "messages": []},
        {"agent": "api", "to": "api", "session": "t", "agentId": "main", "reach": "working", "last": 900, "messages": []}
        """)
        let qs = questions(#"{"questions": [{"id": 5, "who": "web/tests#a1", "text": "Drop the table?", "oneWay": true, "asked": 1, "state": "open"}]}"#).questions
        let (list, _) = Picture.list(ts, questions: qs, now: now)
        #expect(list.map(\.to) == ["web", "api"], "the session that needs the person comes first; its helpers aren't rows")
        #expect(list[0].needs == "Drop the table?")
        #expect(list[0].unread == 2, "a helper's unread count shows on its session")
        var quiet = list[0]
        quiet.needs = nil
        quiet.now = "Splitting the table"
        #expect(Picture.line2(quiet)?.full == "Splitting the table · 2 helpers")
    }

    @Test func theBarNamesTheWorkingAgentThatMovedLast() {
        func agent(_ to: String, _ state: Picture.State, now: String?, last: Double) -> Picture.Agent {
            var a = Picture.Agent(to: to, forText: to, state: state)
            (a.now, a.last) = (now, last)
            return a
        }
        let lead = Picture.lead([agent("a", .working, now: "x", last: 5), agent("b", .working, now: "y", last: 9),
                                 agent("c", .working, now: nil, last: 20), agent("d", .ready, now: "z", last: 30)])
        #expect(lead?.agent.to == "b")
        #expect(lead?.others == 2, "every other working agent counts, with or without a Now")
        #expect(Picture.lead([agent("d", .ready, now: "z", last: 30)]) == nil)
    }

    @Test func readyIdleAndEndedAreTheWordsAndListeningIsReady() {
        #expect(Picture.State.of(.listening) == .ready)
        #expect(Picture.State.of(.command) == .working)
        #expect([Reach.listening, .working, .idle, .ended].map { Picture.State.of($0).word } == ["Ready", "Working", "Idle", "Ended"])
        #expect(Picture.reachLine(.idle) == "Idle. It sees this when it starts working again.")
    }

    // MARK: Run outcomes

    @Test func aRunWithoutTheEnginesSentenceSaysItsPurposeAndHowItWentNeverTheCommand() {
        let b = board("""
        {"jobs": [], "recent": [{"id": 1, "who": "a", "res": ["test"], "purpose": "Full test suite on the release branch", "code": 1, "ms": 180000, "at": 1},
                                {"id": 2, "who": "a", "res": ["sim"], "purpose": "simctl ui", "auto": true, "code": 0, "ms": 2000, "at": 1}]}
        """)
        #expect(Outcome.sentence(b.recent[0]) == "Full test suite on the release branch: failed after 3 min")
        #expect(Outcome.sentence(b.recent[1]) == "Simulator run: worked in under a minute", "a run the guard wrapped has no words from its agent")
        let runs = Timeline.runs(b.recent, results: [AgentWork.Result(text: "Tests pass, 212 of 212", ok: true, at: 1, from: "run", run: 1)])
        #expect(runs[0].text == "Tests pass, 212 of 212", "the engine's reading wins")
        #expect(runs[0].took == "3 min")
    }

    @Test func theFirstSentenceStopsAtTheEndOfASentenceNotAtADecimal() {
        #expect(Outcome.firstSentence("Rebuilt in 3.5 min. Next I deploy.") == "Rebuilt in 3.5 min.")
        #expect(Outcome.firstSentence("Done\nmore detail") == "Done")
        #expect(Outcome.firstSentence("No period here") == "No period here")
    }

    // MARK: Messages

    @Test func aMessageDecodesItsBadgeSummaryAttachmentsAndPollAndAnOlderOneDecodesWithout() {
        let t = thread("""
        {"agent": "a", "to": "a", "last": 1, "messages": [
          {"id": "m1", "at": 1, "from": "agent", "kind": "note", "badge": "done", "summary": "Parser in", "body": "details", "text": "Parser in", "seen": true,
           "attachments": [{"id": "abc", "kind": "image", "name": "shot.png", "size": 10},
                           {"id": "l1", "kind": "link", "name": "screens", "isDir": true, "path": "/Users/x/web/screens"},
                           {"kind": "markdown", "name": "r.md", "path": "/Users/x/r.md", "pages": 2, "thumb": "AAEC"}],
           "poll": {"id": "p3", "question": "Which?", "options": ["A", "B"], "votes": {"B": ["person", "api"]}}},
          {"id": "m2", "at": 2, "from": "agent", "kind": "done", "text": "Spec draft: kind as the badge"},
          {"id": "m3", "at": 3, "from": "agent", "kind": "note", "text": "plain", "attachments": [{"broken": true}]}]}
        """)
        let m = t.messages[0]
        #expect(m.badge == "done" && m.summary == "Parser in" && m.body == "details" && m.seen == true)
        #expect(m.attachments.map(\.kind) == [.image, .folder, .report])
        #expect(m.attachments[1].live && m.attachments[1].id == "l1")
        #expect(m.attachments[2].thumb == Data([0, 1, 2]))
        #expect(m.poll?.mine == ["B"] && m.poll?.count("B") == 2)
        #expect(t.messages[1].badge == "done")
        #expect(t.messages[2].attachments.first?.name == "file", "an attachment missing its fields still reads")
    }

    @Test func aClosedPollGoesWithTheMostVotesAndATieGoesToTheFirstListed() {
        let p = Poll(id: "p1", question: "?", options: ["A", "B", "C"], votes: ["B": ["x"], "C": ["y"]], closed: true)
        #expect(p.winner == "B")
        #expect(Poll(id: "p", question: nil, options: ["A"]).winner == nil, "no votes, no winner")
    }

    @Test func doingMessagesAndPostsFoldIntoOneLineButABlockedPostStandsAlone() {
        func note(_ id: String, at m: Double, badge: String? = nil) -> ChatItem {
            var i = ChatItem(id: id, kind: .note, at: m * minute, to: "a", agent: "a", text: id)
            i.badge = badge
            return i
        }
        let posts = [ProgressPost(at: 3 * minute, who: "a", state: "doing", text: "post"), ProgressPost(at: 6 * minute, who: "a", state: "blocked", text: "stuck")]
        let es = Timeline.build([note("hi", at: 0), note("step1", at: 2, badge: "doing"), note("step2", at: 4, badge: "doing"), note("bye", at: 8)], posts: posts)
        let kinds = es.compactMap { e -> String? in
            switch e {
            case .text(let i, _, _): i.id
            case .log(let l): "log(\(l.steps.count)):\(l.line)"
            case .blocked(let p): "blocked:\(p.text)"
            default: nil
            }
        }
        #expect(kinds == ["hi", "log(3):3 updates · step2", "blocked:stuck", "bye"])
    }

    @Test func runsAndAgentLinesSitInTheConversationByTime() {
        let i = ChatItem(id: "a", kind: .note, at: 0, to: "web", agent: "web", text: "a")
        let s = try! JSONDecoder().decode(StreamItem.self, from: Data(#"{"id": "b1", "at": 120000, "from": "web", "to": "api", "text": "use staging"}"#.utf8))
        let es = Timeline.build([i], posts: [], runs: [Timeline.Run(id: 9, text: "Tests pass", ok: true, at: 60000)], between: [(s, true)])
        #expect(es.map(\.id) == ["t0.0", "a", "r9", "xb1"])
    }

    @Test func optionsUnderAMessageAreAnsweredByATiedReplyOrBySayingOneOfThem() {
        var ask = ChatItem(id: "x", kind: .note, at: 0, to: "a", agent: "a", text: "Now or later?")
        ask.messageId = "m7"
        ask.options = ["Start now", "Ship first"]
        var tied = ChatItem(id: "y", kind: .mine, at: 10, to: "a", agent: "a", text: "anything")
        tied.answersMessage = "m7"
        tied.answerOption = "Ship first"
        #expect(Timeline.answered(ask, in: [ask, tied]) == "Ship first")
        let said = ChatItem(id: "z", kind: .mine, at: 10, to: "a", agent: "a", text: "start NOW ")
        #expect(Timeline.answered(ask, in: [ask, said]) == "Start now")
        #expect(Timeline.answered(ask, in: [ask]) == nil)
        #expect(Timeline.quickReplies([ask]).isEmpty, "a message with its own options gets those, not guessed ones")
    }

    @Test func onlyTheAgentsMessagesNotYetSeenAreMarkedSeen() {
        var a = ChatItem(id: "1", kind: .note, at: 0, to: "a", agent: "a", text: "x"); a.messageId = "m1"
        var b = ChatItem(id: "2", kind: .note, at: 1, to: "a", agent: "a", text: "y"); b.messageId = "m2"; b.seen = true
        var c = ChatItem(id: "3", kind: .mine, at: 2, to: "a", agent: "a", text: "z"); c.messageId = "m3"
        #expect(Timeline.unseen([a, b, c]) == ["m1"])
    }

    @Test func aDecisionReadsAsWhatWasDecided() {
        #expect(OpenDecision(id: "1", text: "Move the sessions table on Thursday or Friday?", chose: "Thursday", why: nil, at: 1).sentence == "Thursday.")
        #expect(OpenDecision(id: "1", text: "Postgres version", chose: "16", why: nil, at: 1).sentence == "Postgres version: 16.")
    }

    // MARK: Reading what agents send

    @Test func markdownBecomesBlocks() {
        let b = Markdown.blocks("""
        # Edge cases

        Two broke the parser.
        It reads both now.

        1. Run it twice
        2. Sitting out

        - a
          continued
        - b

        | Case | Hands |
        |---|---|
        | Twice | 3 |

        ```
        let x = 1
        ```

        > next
        ---
        """)
        #expect(b == [.heading(1, "Edge cases"), .paragraph("Two broke the parser. It reads both now."), .list(ordered: true, items: ["Run it twice", "Sitting out"]),
                      .list(ordered: false, items: ["a continued", "b"]), .table(header: ["Case", "Hands"], rows: [["Twice", "3"]]), .code("let x = 1"), .quote("next"), .rule])
        #expect(Markdown.title("intro\n\n## Later heading") == "Later heading")
        #expect(Markdown.excerpt("# T\n\nFirst para.") == "First para.")
        #expect(Markdown.minutes(String(repeating: "word ", count: 880)) == 4)
    }

    @Test func csvReadsQuotedCellsWithCommasQuotesAndLineBreaks() {
        let rows = CSV.rows("name,note,amount\r\n\"Smith, J\",\"said \"\"hi\"\"\",1200\n\"two\nlines\",x,-3.5\n")
        #expect(rows == [["name", "note", "amount"], ["Smith, J", "said \"hi\"", "1200"], ["two\nlines", "x", "-3.5"]])
        #expect(CSV.rows("a\tb\n1\t2") == [["a", "b"], ["1", "2"]], "a tab-separated file splits on tabs")
        #expect(CSV.shape(rows) == "2 rows · 3 columns")
        #expect(CSV.numeric("1,200") && CSV.numeric("+1.25") && CSV.numeric("$4") && !CSV.numeric("Ah Kd") && !CSV.numeric(""))
    }

    @Test func cardsSayPagesRowsItemsSizesAndWhereOnTheMac() {
        var pdf = Attachment(id: "1", kind: .pdf, name: "notes.pdf", size: 1_258_291)
        pdf.pages = 12
        #expect(FileWords.card(pdf) == "12 pages · 1.2 MB")
        var folder = Attachment(id: "2", kind: .folder, name: "screens", live: true)
        folder.items = 34
        #expect(FileWords.card(folder) == "34 items")
        #expect(FileWords.clock(14) == "0:14" && FileWords.clock(75) == "1:15")
        #expect(FileWords.size(2048) == "2 KB")
        #expect(FileWords.shortPath("/Users/jordan/poker/src/parse.ts") == "~/poker/src")
    }

    // MARK: The iPad

    @Test func theInspectorShowsAt1180PointsAndWider() {
        #expect(!Layout.showsInspector(width: 1024))
        #expect(Layout.showsInspector(width: 1180))
        #expect(Layout.showsInspector(width: 1366))
    }

    @Test func upDownJAndKMoveThroughAListAndStopAtTheEnds() {
        let ids = ["a", "b", "c"]
        #expect(Layout.move(nil, by: 1, in: ids) == "a")
        #expect(Layout.move("a", by: 1, in: ids) == "b")
        #expect(Layout.move("c", by: 1, in: ids) == "c")
        #expect(Layout.move("a", by: -1, in: ids) == "a")
        #expect(Layout.move("gone", by: 1, in: ids) == "a")
        #expect(Layout.move("a", by: 1, in: []) == nil)
    }

    @Test func picturesSitAloneInAGridOrAsFourTilesWithTheRestCounted() {
        #expect(Layout.grid(1) == (1, 0) && Layout.grid(4) == (4, 0) && Layout.grid(7) == (4, 3))
        #expect(Layout.picture(width: 1170, height: 2532) == (260, 390), "a tall screenshot is cut to half again its width")
        #expect(Layout.picture(width: 200, height: 100) == (200, 100), "a small one keeps its size")
    }
}
