import ActivityKit
import Foundation

// The Live Activity for jobs running on the Mac: the app starts it while a job runs and keeps
// it current while it's open. Nothing pushes to it (the Mac's pushes are sealed, and a Live
// Activity's can't be), so the Lock Screen counts the time down on its own, and once the app
// hasn't looked for a while it says when it last did.
struct RunningAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        // "Simulator: simctl ui", what the first job is for.
        var title: String
        // Whose it is: "Poker arena Big O to Hold'em".
        var who: String
        var started: Date?
        // When dibs expects it to end, if it knows.
        var endsAt: Date?
        // Others running beside it, and waiting for a turn.
        var more: Int
        var waiting: Int
        var checked: Date
    }

    // The Mac's name.
    var mac: String
}
