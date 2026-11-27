import Foundation
import Testing

// Sending from the phone: the person's message shows the moment they send it, says Delivered once
// the Mac has it, and a failed one keeps its words to try again or edit.
@Suite("Sending a message")
struct OutboxTests {
    let t0: Double = 1_800_000_000_000

    func theirs(_ id: String, _ kind: ChatItem.Kind, _ text: String, at: Double) -> ChatItem {
        ChatItem(id: id, kind: kind, at: at, to: "poker", agent: "poker", text: text)
    }

    @Test("a message shows at once as Sending, after everything the thread has")
    func optimistic() {
        var o = Outbox()
        let thread = [theirs("a", .note, "Start on GG now?", at: t0)]
        o.add(to: "poker", text: "  Yes, start now \n", at: t0 - 5_000, id: "x")
        let shown = o.conversation("poker", agent: "poker", thread: thread)
        #expect(shown.count == 2)
        let mine = shown[1]
        #expect(mine.kind == .mine)
        #expect(mine.text == "Yes, start now")
        #expect(mine.outgoing == .sending)
        #expect(mine.shortDelivery == "Sending")
        // The phone's clock ran behind the Mac's: it still sits at the bottom.
        #expect(mine.at >= thread[0].at)
        // Another agent's conversation doesn't show it.
        #expect(o.conversation("web-app", agent: "web-app", thread: []).isEmpty)
    }

    @Test("the Mac took it: Delivered, then gone once the thread has it")
    func delivered() {
        var o = Outbox()
        o.add(to: "poker", text: "Ship it", at: t0, id: "x")
        o.delivered("x")
        #expect(o.conversation("poker", agent: "poker", thread: []).first?.shortDelivery == "Delivered")
        // Not in the thread yet: it stays.
        o.settle("poker", thread: [theirs("old", .mine, "Ship it", at: t0 - 600_000)])
        #expect(o.messages.count == 1)
        // The thread has it now, by the Mac's clock a little before the phone's.
        o.settle("poker", thread: [theirs("m9", .mine, "Ship it", at: t0 - 2_000)])
        #expect(o.messages.isEmpty)
    }

    @Test("a failed message keeps its words, says why, and can be sent again or edited")
    func failedKeepsText() {
        var o = Outbox()
        o.add(to: "poker", text: "Keep the old parser until Friday", at: t0, id: "x")
        o.failed("x", why: "Couldn't reach your Mac. Nothing was sent.")
        let item = o.conversation("poker", agent: "poker", thread: [])[0]
        #expect(item.text == "Keep the old parser until Friday")
        #expect(item.outgoing == .failed("Couldn't reach your Mac. Nothing was sent."))
        #expect(item.shortDelivery == "Not sent")
        // A thread read without it doesn't drop it.
        o.settle("poker", thread: [])
        #expect(o.messages.count == 1)
        // Try again: Sending, the same words.
        #expect(o.retry("x")?.state == .sending)
        #expect(o.messages[0].text == "Keep the old parser until Friday")
        // Edit: off the conversation, its words back for the field.
        #expect(o.remove("x") == "Keep the old parser until Friday")
        #expect(o.messages.isEmpty)
    }

    @Test("a failed send that went through after all settles when the thread shows it")
    func timedOutButSent() {
        var o = Outbox()
        o.add(to: "poker", text: "Go", at: t0, id: "x")
        o.failed("x", why: "Your Mac didn't answer in time.")
        o.settle("poker", thread: [theirs("m3", .mine, "Go", at: t0 + 1_000)])
        #expect(o.messages.isEmpty)
    }

    @Test("the same words sent twice settle one at a time")
    func twice() {
        var o = Outbox()
        o.add(to: "poker", text: "Yes", at: t0, id: "a")
        o.add(to: "poker", text: "Yes", at: t0 + 10_000, id: "b")
        o.settle("poker", thread: [theirs("m1", .mine, "Yes", at: t0 + 500)])
        #expect(o.messages.map(\.id) == ["b"])
    }

    @Test("closed mid-send: read as not sent, words kept, and it survives a save")
    func reopened() throws {
        var o = Outbox()
        o.add(to: "poker", text: "Merge it", at: t0, id: "x")
        let saved = try JSONEncoder().encode(o)
        var back = try JSONDecoder().decode(Outbox.self, from: saved)
        back.reopened()
        guard case .failed? = back.messages.first?.state else { Issue.record("expected not sent"); return }
        #expect(back.messages.first?.text == "Merge it")
    }

    @Test("an option picked shows as answered before the thread has it")
    func optionAnswered() {
        var ask = theirs("q", .note, "Start on GG now, or ship PokerStars first?", at: t0)
        ask.options = ["Start on GG now", "Ship PokerStars first"]
        var o = Outbox()
        o.add(to: "poker", text: "Ship PokerStars first", at: t0 + 1_000)
        let shown = o.conversation("poker", agent: "poker", thread: [ask])
        #expect(Timeline.answered(ask, in: shown) == "Ship PokerStars first")
    }
}

@Suite("Yes or no in one tap")
struct YesNoTests {
    func question(_ text: String, options: [String]? = nil) throws -> Question {
        var json: [String: Any] = ["id": 7, "who": "poker", "text": text, "oneWay": true, "asked": 0, "state": "open"]
        if let options { json["options"] = options }
        return try JSONDecoder().decode(Question.self, from: JSONSerialization.data(withJSONObject: json))
    }

    @Test("a yes or no question without options gets Yes and No on its Inbox row")
    func inbox() throws {
        let q = try question("All 128 hands pass. Should I merge gg-import into main now?")
        #expect(Inbox.answers(q) == ["Yes", "No"])
        #expect(Inbox.inline(q).shown == ["Yes", "No"])
        #expect(Inbox.inline(q).more == false)
    }

    @Test("its own options win, and A-or-B or open questions get none")
    func notYesNo() throws {
        #expect(Inbox.answers(try question("Merge now?", options: ["Merge", "Wait"])) == ["Merge", "Wait"])
        #expect(Inbox.answers(try question("Should I merge now or after the release?")).isEmpty)
        #expect(Inbox.answers(try question("What should the hand list sort by?")).isEmpty)
    }
}

@Suite("A job's sheet in plain words")
struct JobSheetWordsTests {
    func job(_ state: String, purpose: String?) throws -> PageBoard.Job {
        var json: [String: Any] = ["id": 1, "state": state, "who": "poker", "res": ["xcode-build"], "cmd": "xcodebuild -scheme X", "prio": "normal"]
        if let purpose { json["purpose"] = purpose }
        return try JSONDecoder().decode(PageBoard.Job.self, from: JSONSerialization.data(withJSONObject: json))
    }

    @Test("it leads with what the job is for, never its command")
    func purpose() throws {
        #expect(Jobs.purpose(try job("running", purpose: "build 164 for the second screenshot pass")) == "Build 164 for the second screenshot pass")
        let bare = Jobs.purpose(try job("waiting", purpose: nil))
        #expect(bare == "Waiting to build")
        #expect(!bare.contains("xcodebuild"))
    }

    @Test("each option says what it does to this job")
    func effects() throws {
        let waiting = try job("waiting", purpose: "x"), running = try job("running", purpose: "x")
        #expect(Jobs.effect(.last, on: waiting).contains("starts before it"))
        #expect(Jobs.effect(.last, on: running).contains("pauses if urgent work"))
        #expect(Jobs.effect(.stop, on: running).contains("Its agent is told"))
        for a in Jobs.actions(running) + Jobs.actions(waiting) {
            #expect(!Jobs.effect(a, on: running).lowercased().contains("dibs"))
        }
    }
}

@Suite("An alert's fix as a button")
struct AlertFixTests {
    @Test("the command for agents becomes the job action the phone performs, never text")
    func actions() {
        #expect(AlertFix.action(#"dibs boost 26745 urgent -m "why""#)! == (Jobs.Action.first, 26745))
        #expect(AlertFix.action("dibs boost 26745 high -m \"why\"")! == (Jobs.Action.first, 26745))
        #expect(AlertFix.action("dibs boost 12 normal")! == (Jobs.Action.normal, 12))
        #expect(AlertFix.action("dibs stop 26740 --owner web-app")! == (Jobs.Action.stop, 26740))
        #expect(AlertFix.title(.first) == "Let it go first")
    }

    @Test("a fix that isn't a job action gets no button")
    func none() {
        #expect(AlertFix.action(nil) == nil)
        #expect(AlertFix.action("kill 4412") == nil)
        #expect(AlertFix.action(#"dibs ask "crash in dibs run""#) == nil)
        #expect(AlertFix.action("dibs service install relay") == nil)
    }
}
