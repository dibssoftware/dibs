import ActivityKit
import Foundation

// The Live Activity for agents at work on the Mac: one agent's For and Now, and how many others
// are working. The app starts it while an agent works and keeps it current while it's open. Nothing pushes to it (the Mac's pushes are sealed, and a Live
// Activity's can't be), so the Lock Screen counts the time down on its own, and once the app
// hasn't looked for a while it says when it last did.
struct RunningAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        // What the agent is for: "Poker hand tracker".
        var title: String
        // What it's doing now: "Parsing hand histories".
        var who: String
        // A job's start and end, only when what it's doing now is that job: its countdown.
        var started: Date?
        var endsAt: Date?
        // Other agents working beside it, and jobs waiting for a turn.
        var more: Int
        var waiting: Int
        var checked: Date
        // Its plan's progress, "3 of 5", in place of a countdown.
        var plan: String? = nil
    }

    // The Mac's name.
    var mac: String
}
