import Foundation
import Testing

@Suite("Needs you and Agents")
struct InboxTests {
    let questions = try! JSONDecoder().decode(QuestionList.self, from: Data("""
    {"questions": [
      {"id": 21, "who": "web-app", "text": "Drop the sessions table?", "options": ["drop it", "keep it"], "oneWay": true,
       "recommend": "drop it", "asked": 600, "state": "open", "waiting": true},
      {"id": 22, "who": "onboarding", "text": "Blue or green?", "options": ["blue", "green"], "oneWay": false, "asked": 700, "state": "open"},
      {"id": 19, "who": "web-app", "text": "Ship?", "oneWay": true, "asked": 100, "state": "answered", "answer": "yes"}
    ]}
    """.utf8))

    let threads = try! JSONDecoder().decode(ThreadList.self, from: Data("""
    {"desk": "desk", "threads": [
      {"agent": "web-app", "to": "web-app", "unread": 2, "last": 650, "reach": "listening", "messages": [
        {"id": "m1", "at": 200, "from": "agent", "kind": "note", "text": "Old news."},
        {"id": "m2", "at": 500, "from": "agent", "kind": "note", "text": "Release is built."},
        {"id": "q21", "at": 600, "from": "agent", "kind": "question", "text": "Drop the sessions table?", "questionId": 21, "state": "open"},
        {"id": "m3", "at": 650, "from": "dibs", "kind": "notice", "text": "your job used 9 GB"}
      ]},
      {"agent": "web-app", "label": "tests", "agentId": "a1", "to": "web-app/tests", "unread": 1, "last": 800, "alive": false, "messages": [
        {"id": "m4", "at": 800, "from": "agent", "kind": "note", "text": "All green."}
      ]},
      {"agent": "desk", "to": "desk", "unread": 0, "last": 50, "reach": "idle", "messages": []}
    ]}
    """.utf8))

    // A dibs that ranks the questions (it sends groups) is shown in its order: each project's
    // together, the one an agent is stopped on first. An older dibs's list is sorted here as before.
    @Test func theMacsRankedOrderIsKept() throws {
        let ranked = try JSONDecoder().decode(QuestionList.self, from: Data("""
        {"questions": [
          {"id": 7, "who": "ios", "text": "Upload build 12 to TestFlight now?", "oneWay": true, "asked": 900, "state": "open", "waiting": true},
          {"id": 3, "who": "ios", "text": "Tag release 3.1 on GitHub now?", "oneWay": true, "asked": 100, "state": "open"},
          {"id": 5, "who": "api", "text": "Publish the api docs now?", "oneWay": true, "asked": 50, "prio": "high", "state": "open"}
        ], "groups": [{"project": "~/ios", "ids": [7, 3]}, {"project": "~/api", "ids": [5]}]}
        """.utf8))
        #expect(ranked.open.map(\.id) == ["7", "3", "5"])
        #expect(ranked.groups?.map(\.ids) == [[7, 3], [5]])
        #expect(Inbox.needs(ranked, threads: [], seen: [:], board: nil).questions.map(\.id) == ["7", "3", "5"])
        #expect(questions.groups == nil)
        #expect(questions.open.map(\.id) == ["21", "22"])
    }

    @Test func onlyOneWayOpenQuestionsWaitOnThePerson() {
        #expect(Inbox.questions(questions).map(\.id) == ["21"])
    }

    @Test func unreadNotesNewestFirstWithoutQuestionsOrNotices() {
        let notes = Inbox.unreadNotes(threads.threads, questions: questions.questions, seen: [:])
        #expect(notes.map(\.message.text) == ["All green.", "Release is built."])
        #expect(notes.first?.who == Inbox.Who(name: "tests", parent: "web-app"))
    }

    @Test func aThreadOpenedOnThePhoneStopsCounting() {
        let notes = Inbox.unreadNotes(threads.threads, questions: questions.questions, seen: ["web-app/tests": 800])
        #expect(notes.map(\.message.text) == ["Release is built."])
    }

    @Test func agentsNewestFirstWithTheirState() {
        let agents = Inbox.agents(threads.threads)
        #expect(agents.map(\.to) == ["web-app/tests", "web-app", "desk"])
        #expect(agents.map(Inbox.state(of:)) == ["Ended", "Ready", "Idle"], "listening read as 'it hears me'; Ready says what it means")
        #expect(Inbox.name(of: agents[2], desk: "desk") == "dibs")
    }

    @Test func aConversationHoldsOnlyItsOwnQuestions() {
        let web = threads.threads[0]
        let items = Inbox.conversation(web, questions: questions.questions, desk: "desk")
        #expect(items.map(\.text) == ["Old news.", "Release is built.", "Drop the sessions table?"])
        #expect(items.last?.question?.open == true)
    }
}
