import Foundation
import Testing

// What `dibs brief --json` says needs the person, as the menu bar and the notifications show it.
@Suite("Brief")
struct BriefTests {
    @Test func aQuestionCarriesItsAnswersAndAThreadItsName() throws {
        let b = try JSONDecoder().decode(Brief.self, from: Data("""
        {"needs": [
          {"kind": "question", "id": "q7", "who": "api#main", "questionId": 7, "text": "Ship it?", "options": ["yes", "wait"], "recommend": "wait", "cantUndo": "it goes to everyone", "at": 5},
          {"kind": "disk", "id": "disk-2026-12-27", "who": null, "text": "This computer is almost full", "detail": "4.0 GB left."},
          {"kind": "ask", "id": "a1", "who": "web", "all": [{"text": "Blue or red?", "then": "I'd say red."}], "more": 1}],
         "threads": [{"to": "api#main", "name": "Login page", "state": "working", "helpers": {"total": 0}}, {"to": 3}]}
        """.utf8))
        #expect(b.needs[0].questionId == "7" && b.needs[0].options == ["yes", "wait"] && b.needs[0].recommend == "wait")
        #expect(b.needs.map(\.words) == ["Ship it?", "4.0 GB left.", "Blue or red? I'd say red.\nAnd 1 more question in its thread."])
        #expect(b.threads.map(\.name) == ["Login page"], "a thread it can't read is left out, not the whole list")
    }

    @Test func anOlderDibsWithoutThreadsStillSaysWhatNeedsThePerson() throws {
        let b = try JSONDecoder().decode(Brief.self, from: Data(#"{"needs": [{"kind": "halt", "id": "halt", "text": "New work is on hold"}]}"#.utf8))
        #expect(b.needs.count == 1 && b.threads.isEmpty && b.needs[0].options == nil)
    }
}
