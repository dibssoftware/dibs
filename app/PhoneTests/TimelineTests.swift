import Foundation
import Testing

// A conversation laid out as Messages does: runs of one side's texts, time dividers after a
// pause, and the agent's progress posts between the texts when it posted them.
@Suite("Laying out a conversation")
struct TimelineTests {
    let t0: Double = 1_800_000_000_000
    let min: Double = 60_000

    func text(_ id: String, _ kind: ChatItem.Kind, at m: Double) -> ChatItem {
        ChatItem(id: id, kind: kind, at: t0 + m * min, to: "web-app", agent: "web-app", text: id)
    }
    func post(_ text: String, at m: Double, state: String = "doing") -> ProgressPost {
        ProgressPost(at: t0 + m * min, who: "web-app", task: "login", state: state, text: text)
    }
    func shape(_ es: [Timeline.Entry]) -> [String] {
        es.map {
            switch $0 {
            case .time: "|"
            case .text(let i, let first, let last): "\(i.id)\(first ? "<" : "")\(last ? ">" : "")"
            case .log(let l): "l:" + l.steps.map(\.text).joined(separator: "+")
            case .blocked(let p): "b:\(p.text)"
            case .run(let r): "r:\(r.text)"
            case .decided(let i): "d:\(i.id)"
            case .between(let s, let out): "\(out ? ">" : "<"):\(s.text)"
            }
        }
    }

    @Test func textsInARowAreOneRunAndTheOtherSideStartsANewOne() {
        let es = Timeline.build([text("a", .note, at: 0), text("b", .note, at: 1), text("c", .mine, at: 2), text("d", .mine, at: 2.5), text("e", .note, at: 3)], posts: [])
        #expect(shape(es) == ["|", "a<", "b>", "c<", "d>", "e<>"])
    }

    @Test func aLongPauseStartsANewExchangeUnderATimeDivider() {
        let es = Timeline.build([text("a", .mine, at: 0), text("b", .mine, at: 25)], posts: [])
        #expect(shape(es) == ["|", "a<>", "|", "b<>"])
    }

    @Test func progressPostsFoldIntoOneWorkLineBetweenTheTextsAndBreakTheRun() {
        let es = Timeline.build([text("a", .note, at: 0), text("b", .note, at: 4)], posts: [post("tests pass", at: 2, state: "done"), post("long ago", at: -600)])
        #expect(shape(es) == ["|", "a<>", "l:tests pass", "b<>"])
    }

    @Test func withNoTextsYetTheLatestFewPostsShowAsOneWorkLine() {
        let posts = (0 ..< 6).map { post("step \($0)", at: Double($0)) }
        #expect(shape(Timeline.build([], posts: posts)) == ["|", "l:step 2+step 3+step 4+step 5"])
    }

    @Test func aDividerSaysTodayYesterdayTheWeekdayOrTheDate() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        let now = Date(ms: t0)
        #expect(Timeline.divider(now.addingTimeInterval(-60), now: now, calendar: cal).hasPrefix("Today "))
        #expect(Timeline.divider(now.addingTimeInterval(-86400), now: now, calendar: cal).hasPrefix("Yesterday "))
        #expect(!Timeline.divider(now.addingTimeInterval(-3 * 86400), now: now, calendar: cal).hasPrefix("Yesterday"))
        #expect(Timeline.divider(now.addingTimeInterval(-30 * 86400), now: now, calendar: cal).contains(","))
    }

    @Test func aYesOrNoQuestionTheAgentEndedOnGetsOneTapAnswersUntilThePersonReplies() {
        let ask = text("Want me to add those 5 at the same $3 bid? Yes or no.", .note, at: 0)
        #expect(Timeline.quickReplies([ask]) == ["Yes", "No"])
        #expect(Timeline.quickReplies([text("Done. Should I ship it?", .note, at: 0)]) == ["Yes", "No"])
        #expect(Timeline.quickReplies([ask, text("Yes", .mine, at: 1)]).isEmpty)
        #expect(Timeline.quickReplies([text("Staging or prod?", .note, at: 0)]).isEmpty)
        #expect(Timeline.quickReplies([text("What should the title say?", .note, at: 0)]).isEmpty)
        #expect(Timeline.quickReplies([text("Tests pass.", .note, at: 0)]).isEmpty)
    }

    // TestFlight, build 15: "yes and no I don't see a question".
    @Test func theYesAndNoButtonsComeWithTheQuestionTheyAnswer() {
        let long = "Rebuilt the parser. All 214 hands import now, and the GG files keep their timestamps.\n\nWant me to add those 5 at the same $3 bid? Yes or no."
        let asked = Timeline.asked([text(long, .note, at: 0)])
        #expect(asked?.id == long)
        #expect(asked?.line == "Want me to add those 5 at the same $3 bid?")
        // Too short to stand alone: the sentence before comes with it.
        #expect(Timeline.question("Tests pass on all three. Ship it?") == "Tests pass on all three. Ship it?")
        #expect(Timeline.question("Should I merge **phoneui** into main?") == "Should I merge phoneui into main?")
        // No buttons, no line.
        #expect(Timeline.asked([text("Staging or prod?", .note, at: 0)]) == nil)
        #expect(Timeline.asked([text("Should I ship it?", .note, at: 0), text("Yes", .mine, at: 1)]) == nil)
    }

    // TestFlight, build 15: "This More is hard to read" on a two-line reply.
    @Test func onlyALongMessageFoldsAndFoldedItStillShowsItsFirstLines() {
        #expect(Timeline.folded("Got it, all moving:", body: "- the parser\n- the importer\n- the hand view") == nil)
        let medium = (1 ... 15).map { "- step \($0) of the plan" }.joined(separator: "\n")
        #expect(Timeline.folded("Here's the plan:", body: medium) == nil)
        let long = (1 ... 40).map { "- step \($0) of the plan" }.joined(separator: "\n")
        let start = Timeline.folded("Here's the plan:", body: long)
        #expect(start?.split(separator: "\n").count == 9)
        #expect(start?.hasPrefix("- step 1 of the plan") == true)
        // One huge paragraph is cut at a word, not shown whole or as nothing.
        let wall = Array(repeating: "word", count: 400).joined(separator: " ")
        let cut = Timeline.folded("Findings", body: wall)
        #expect(cut?.hasSuffix("word...") == true)
        #expect((cut?.count ?? 0) <= 9 * Timeline.lineChars + 3)
        // A heading, then a long paragraph: the preview shows the paragraph's start, not the heading alone.
        let para = Array(repeating: "token", count: 120).joined(separator: " ")
        let report = Timeline.folded("How the index works", body: "## What changed\n\n" + para + "\n\n" + para)
        #expect(report?.hasPrefix("## What changed\n\ntoken token") == true)
        #expect(report?.hasSuffix("token...") == true)
        // A code block cut partway is closed, so the rest of the bubble isn't read as code.
        let code = "```\n" + (1 ... 40).map { "line \($0)" }.joined(separator: "\n") + "\n```"
        #expect(Timeline.folded("Log", body: code)?.hasSuffix("\n```") == true)
    }
}
