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
}
