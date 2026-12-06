import Testing

// w2: a dibs say that ended in "Yes or no?" showed Yes and No under a row cut off before the
// question. Every place that cuts a question's text short shows Ask.split's ask whole.
struct AskTests {
    // The message from 2026-11-28 that showed buttons without its question, shortened.
    static let gpu = """
    Solver: the new engine is 22x faster on 3-player rivers, 9x on 3-player turns, only 2x on 4-player. Same answers as before.

    GPU, your call: the plan is 2 cheap GPUs (RTX 4090) at $0.89/hour each for 7 days, about 7,400 spots from real app hands. About $230 total, hard cap $250. Day 1 is a ~$2 test that stops everything if the answers don't match this Mac or it isn't 3x faster. Yes or no?
    """

    @Test func aLongMessageEndingInYesOrNoKeepsItsQuestionApartFromTheContext() {
        let parts = Ask.split(Self.gpu)
        #expect(parts.ask.hasPrefix("GPU, your call: the plan is 2 cheap GPUs"))
        #expect(parts.ask.hasSuffix("or it isn't 3x faster."))
        #expect(parts.context == "Solver: the new engine is 22x faster on 3-player rivers, 9x on 3-player turns, only 2x on 4-player. Same answers as before.")
    }

    @Test func aLastParagraphTooLongToShowWholeGivesItsLastSentence() {
        let long = "Context first.\n\n" + Array(repeating: "The run finished and the numbers moved a little.", count: 8).joined(separator: " ") + " Should I ship build 214 to TestFlight now?"
        let parts = Ask.split(long)
        #expect(parts.ask == "Should I ship build 214 to TestFlight now?")
        #expect(parts.context.hasPrefix("Context first."))
        #expect(parts.context.hasSuffix("moved a little."))
    }

    @Test func theQuestionIsNeverEmptyAndNeverRepeatedInTheContext() {
        for text in ["Ship build 214 to the App Store?", "Tests pass on all three. Ship it?", "Rebuilt it.\n\nShould I merge **phoneui** into main?",
                     "Yes or no?", "   ", "Deleting the branch loses 3 commits: ok to go ahead?", "No punctuation at all"] {
            let parts = Ask.split(text)
            if !text.trimmingCharacters(in: .whitespaces).isEmpty { #expect(!parts.ask.isEmpty, "\(text)") }
            if !parts.context.isEmpty { #expect(!parts.context.contains(parts.ask), "\(text)") }
        }
        #expect(Ask.split("Ship build 214 to the App Store?") == ("", "Ship build 214 to the App Store?"))
        // Too short to stand alone: the sentence before comes with it, and the context is empty.
        #expect(Ask.split("Tests pass on all three. Ship it?") == ("", "Tests pass on all three. Ship it?"))
        #expect(Ask.split("Rebuilt it.\n\nShould I merge **phoneui** into main?") == ("Rebuilt it.", "Should I merge phoneui into main?"))
        #expect(Ask.split("Yes or no?").ask == "Yes or no?")
    }
}
