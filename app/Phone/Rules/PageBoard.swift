import Foundation

// GET /api/board?posts=0 as the page reads it (snapshot in src/web.mjs), not `dibs --json`:
// the jobs already merged into one list, the Mac's name, a halt, handoffs, and what this
// caller may do. Everything but the jobs is optional, so an older or newer dibs still decodes.
struct PageBoard: Decodable, Sendable {
    var name: String?
    var jobs: [Job]
    var halt: Halt?
    var handoffs: [Handoff]
    // What holds every new job back right now, in a sentence's end, or empty.
    var hold: String?
    var canAct: Bool
    var canTalk: Bool
    // Runs dibs later will start (0.0.70), and the runs that ended today (0.0.185).
    var later: [Later]
    var recent: [Recent]
    // dibs's alerts: what's wrong on the Mac and its fix (src/alerts.mjs), open ones first.
    var alerts: [DibsAlert]
    // The Mac's memory, disk and load right now, for the Inbox's line under its headline, as the page has.
    var machine: MacInfo.Reading?
    var limits: String?
    // Open, not dismissed: what the Mac tab's badge counts.
    var alertCount: Int { alerts.filter { $0.open && $0.dismissed != true }.count }

    struct Later: Decodable, Sendable, Identifiable, Hashable {
        var id: String
        var state: String
        var who: String
        var res: [String]
        var purpose: String?
        // "at 02:00 AM Thu, Nov 26", or what it waits on.
        var when: String?
        var at: Double?
    }

    struct Recent: Decodable, Sendable, Identifiable, Hashable {
        var id: Int
        var who: String
        var res: [String]
        var purpose: String?
        // The command's exit code; nil when dibs never saw one.
        var code: Int?
        var ms: Double
        var at: Double
        // A run dibs's guard wrapped by itself: its purpose is the command's tool and verb, not words an agent wrote.
        var auto: Bool?
        var ok: Bool { code == 0 }
        // "login tests", or for a wrapped run "Simulator: simctl ui".
        var title: String {
            guard let purpose, !purpose.isEmpty else { return Jobs.resources(res) }
            return auto == true ? "\(Jobs.resources(res)): \(purpose)" : purpose
        }
    }

    struct Halt: Decodable, Sendable, Hashable {
        var at: Double?
        var until: Double?
        var reason: String?
        var by: String?
    }

    struct Handoff: Decodable, Sendable, Identifiable, Hashable {
        var id: String
        var title: String
        var context: String?
        var from: String
        var to: String?
        var state: String
        var taker: String?
        var at: Double?
        var takenAt: Double?
    }

    struct Job: Decodable, Sendable, Identifiable, Hashable {
        var id: Int
        // running, paused or waiting.
        var state: String
        var who: String
        var label: String?
        var res: [String]
        var purpose: String?
        var cmd: String?
        var project: String?
        var kind: String?
        var started: Double?
        var endsAt: Double?
        var headline: String?
        var ends: String?
        var paused: String?
        var prio: String
        var place: Int?
        var queued: Double?
        var startsAt: Double?
        var blocked: String?
        var waitingFor: String?
        var auto: Bool?

        enum CodingKeys: String, CodingKey {
            case id, state, who, label, res, purpose, cmd, project, kind, started, endsAt, headline, ends, paused, prio, place, queued, startsAt, blocked, waitingFor, auto
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(Int.self, forKey: .id)
            state = c.lenient(.state) ?? "running"
            who = c.lenient(.who) ?? "an agent"
            label = c.lenient(.label)
            res = c.lenient(.res) ?? []
            purpose = c.lenient(.purpose)
            cmd = c.lenient(.cmd)
            project = c.lenient(.project)
            kind = c.lenient(.kind)
            started = c.lenient(.started)
            endsAt = c.lenient(.endsAt)
            headline = c.lenient(.headline)
            ends = c.lenient(.ends)
            paused = c.lenient(.paused)
            prio = c.lenient(.prio) ?? "normal"
            place = c.lenient(.place)
            queued = c.lenient(.queued)
            startsAt = c.lenient(.startsAt)
            blocked = c.lenient(.blocked)
            waitingFor = c.lenient(.waitingFor)
            auto = c.lenient(.auto)
        }

        var waiting: Bool { state == "waiting" }
        var isPaused: Bool { state == "paused" }
        // What it's for, in the agent's words, or what it uses and its tool for a run the guard
        // wrapped ("Simulator: simctl ui"), or its command.
        var title: String {
            if auto == true, let purpose { return "\(Jobs.resources(res)): \(purpose)" }
            return purpose ?? cmd ?? Jobs.resources(res)
        }
    }

    enum CodingKeys: String, CodingKey { case name, computer, jobs, halt, handoffs, hold, canAct, canTalk, later, recent, alerts, machine, limits }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // computer: the name its owner gave the Mac; name, its host name, from a Mac before 0.0.186.
        name = ((c.lenient(.computer) as String?) ?? (c.lenient(.name) as String?)).flatMap { $0.isEmpty ? nil : $0 }
        jobs = (c.lenient(.jobs) as [Lenient<Job>]?)?.compactMap(\.value) ?? []
        halt = c.lenient(.halt)
        handoffs = (c.lenient(.handoffs) as [Lenient<Handoff>]?)?.compactMap(\.value) ?? []
        hold = (c.lenient(.hold) as String?).flatMap { $0.isEmpty ? nil : $0 }
        canAct = c.lenient(.canAct) ?? false
        canTalk = c.lenient(.canTalk) ?? false
        later = (c.lenient(.later) as [Lenient<Later>]?)?.compactMap(\.value) ?? []
        recent = (c.lenient(.recent) as [Lenient<Recent>]?)?.compactMap(\.value) ?? []
        alerts = (c.lenient(.alerts) as [Lenient<DibsAlert>]?)?.compactMap(\.value) ?? []
        machine = c.lenient(.machine)
        limits = c.lenient(.limits)
    }
}
