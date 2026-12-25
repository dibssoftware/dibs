import Foundation

// What the Mac tab shows, from the page's reads: the board's machine reading and alerts
// (GET /api/board?posts=0, snapshot in src/web.mjs), the group (GET /api/machines), the
// settings (GET /api/settings) and the signed-in devices (GET /api/paired). Plain functions,
// so the tests can feed them JSON. Every field is optional: an older or newer dibs still decodes.
enum MacInfo {
    // Under this much free memory, dibs holds new jobs (the page's gauge says the same).
    static let memFloor = 15.0
    // dibs's default minDisk (src/config.mjs) when the limits line doesn't name the floor.
    static let diskFloor = 5.0 * 1_073_741_824
    // dibs's default maxSwap: past it, work below urgent keeps extra disk free.
    static let swapCeiling = 4.0 * 1_073_741_824

    // MARK: The board's half the shared PageBoard doesn't read

    struct Board: Decodable, Sendable {
        var name: String?
        var machine: Reading
        var limits: String?
        var hold: String?
        var alerts: [DibsAlert]
        var caps: [Cap]

        enum CodingKeys: String, CodingKey { case name, machine, limits, hold, alerts, caps }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = c.lenient(.name)
            machine = c.lenient(.machine) ?? Reading()
            limits = (c.lenient(.limits) as String?).flatMap { $0.isEmpty ? nil : $0 }
            hold = (c.lenient(.hold) as String?).flatMap { $0.isEmpty ? nil : $0 }
            alerts = (c.lenient(.alerts) as [Lenient<DibsAlert>]?)?.compactMap(\.value) ?? []
            caps = (c.lenient(.caps) as [Lenient<Cap>]?)?.compactMap(\.value) ?? []
        }
    }

    // memFree is a percent; diskFree and swapUsed are bytes.
    struct Reading: Decodable, Sendable, Equatable {
        var memFree: Double?
        var diskFree: Double?
        var swapUsed: Double?
        var load: Double?
        var cores: Int?
    }

    // dibs cap: an agent whose work runs behind everyone else's, or only when nothing waits.
    struct Cap: Decodable, Sendable, Hashable, Identifiable {
        var who: String
        var prio: String
        var by: String?
        var id: String { who }

        var line: String {
            let how = prio == "idle" ? "Runs only when nothing else is waiting" : "Runs behind everyone else"
            return how + (by.map { ", set by \($0 == "owner" || $0.hasPrefix("the person") ? "you" : $0)" } ?? "") + "."
        }
    }

    // MARK: Health

    struct Gauge: Hashable, Identifiable {
        var name: String
        var value: String
        // Where dibs starts holding work back, or nil when it doesn't.
        var note: String?
        // 0 to 1: how close it is to holding work back.
        var fill: Double
        var bad: Bool
        var id: String { name }
    }

    // The floor the limits line names ("disk 120 GB free (floor 5 GB)"), else dibs's default.
    static func diskFloor(_ limits: String?) -> Double {
        guard let limits, let r = limits.range(of: #"floor ([\d.]+) GB"#, options: .regularExpression),
              let n = Double(limits[r].dropFirst(6).dropLast(3)) else { return diskFloor }
        return n * 1_073_741_824
    }

    static func gauges(_ m: Reading, limits: String?, maxLoad: Double?) -> [Gauge] {
        var out: [Gauge] = []
        if let f = m.memFree {
            out.append(Gauge(name: "Memory", value: "\(Int(f.rounded()))% free", note: "New jobs wait under \(Int(memFloor))%", fill: min(1, max(0, 1 - f / 100)), bad: f < memFloor))
        }
        if let d = m.diskFree {
            let floor = diskFloor(limits)
            out.append(Gauge(name: "Disk", value: "\(Format.gb(d)) free", note: "Nothing new starts under \(Format.gb(floor))", fill: min(1, floor / max(1, d)), bad: d < floor))
        }
        if let s = m.swapUsed {
            out.append(Gauge(name: "Swap", value: s < 1_048_576 ? "None" : "\(Format.gb(s)) used", note: nil, fill: min(1, s / swapCeiling), bad: s > swapCeiling))
        }
        if let l = m.load {
            let cores = m.cores.map { " on \($0) cores" } ?? ""
            let limit = maxLoad ?? m.cores.map(Double.init) ?? 1
            out.append(Gauge(name: "Load", value: String(format: "%.1f", l) + cores, note: maxLoad.map { "Normal work waits past \($0.formatted())" }, fill: min(1, l / max(1, limit)), bad: maxLoad.map { l > $0 } ?? false))
        }
        return out
    }

    // What's wrong, one plain sentence each, worst first. Empty when all is well.
    static func problems(_ m: Reading, limits: String?, maxLoad: Double?) -> [String] {
        var out: [String] = []
        if let d = m.diskFree {
            let floor = diskFloor(limits)
            if d < floor { out.append("The disk is almost full: \(Format.gb(d)) left. Nothing new starts until it's back over \(Format.gb(floor)).") }
        }
        if let f = m.memFree, f < memFloor {
            out.append("Memory is low: \(Int(f.rounded()))% free. New jobs wait until more frees up.")
        }
        if let s = m.swapUsed, s > swapCeiling {
            out.append("The Mac is using \(Format.gb(s)) of swap, so everything runs slower.")
        }
        if let l = m.load, let max = maxLoad, l > max {
            out.append("The Mac is busy: load \(String(format: "%.1f", l)), past its limit of \(max.formatted()). Normal and lower work waits.")
        }
        return out
    }

    // MARK: Alerts

    // Open ones to act on, newest first; the rest (gone, or dismissed) go in a folded list.
    static func openAlerts(_ alerts: [DibsAlert]) -> [DibsAlert] {
        alerts.filter { $0.open && $0.dismissed != true }.sorted { (rank($0.level), -$0.since) < (rank($1.level), -$1.since) }
    }

    static func pastAlerts(_ alerts: [DibsAlert]) -> [DibsAlert] {
        alerts.filter { !$0.open || $0.dismissed == true }.sorted { ($0.resolvedAt ?? $0.since) > ($1.resolvedAt ?? $1.since) }
    }

    private static func rank(_ level: String) -> Int { ["urgent": 0, "warn": 1].first { $0.key == level }?.value ?? 2 }

    static func pastLine(_ a: DibsAlert, now: Date = .now) -> String {
        if let r = a.resolvedDate { return "Fixed \(Span.ago(now.timeIntervalSince(r)))" }
        return "Dismissed, still going since \(Format.stamp(a.sinceDate, now: now))"
    }

    // MARK: Holding new jobs

    enum HoldFor: String, CaseIterable, Identifiable {
        case ten = "10m", half = "30m", hour = "1h", lifted = ""
        var id: String { rawValue }
        var title: String {
            switch self {
            case .ten: "10 min"
            case .half: "30 min"
            case .hour: "1 hour"
            case .lifted: "Until I lift it"
            }
        }
        var span: String? { self == .lifted ? nil : rawValue }
    }

    // A hold with no end needs a reason: POST /api/halt refuses one with neither.
    static func canHold(_ span: HoldFor, reason: String) -> Bool {
        span != .lifted || !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    // MARK: Other machines in the group

    struct Machines: Decodable, Sendable {
        var name: String?
        var pace: String?
        var cores: Int?
        var budget: String?
        var maxLoad: Double?
        var group: Group?

        enum CodingKeys: String, CodingKey { case name, pace, cores, budget, maxLoad, group }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = c.lenient(.name)
            pace = c.lenient(.pace)
            cores = c.lenient(.cores)
            budget = c.lenient(.budget)
            maxLoad = c.lenient(.maxLoad)
            group = c.lenient(.group)
        }

        // Every machine but this one, by name.
        var others: [Peer] {
            guard let g = group else { return [] }
            return g.machines.filter { $0.name != g.me }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        }
    }

    struct Group: Decodable, Sendable {
        var coordinator: String?
        var me: String?
        var error: String?
        var machines: [Peer]

        enum CodingKeys: String, CodingKey { case coordinator, me, error, machines }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            coordinator = c.lenient(.coordinator)
            me = c.lenient(.me)
            error = c.lenient(.error)
            machines = (c.lenient(.machines) as [Lenient<Peer>]?)?.compactMap(\.value) ?? []
        }
    }

    struct Peer: Decodable, Sendable, Identifiable {
        var name: String
        var os: String?
        var cores: Int?
        var load: Double?
        var memFree: Double?
        var diskFree: Double?
        var version: String?
        var lost: Bool?
        var age: Double?
        var board: PeerBoard?
        var ondemand: OnDemand?
        var id: String { name }
    }

    struct PeerBoard: Decodable, Sendable {
        struct Row: Decodable, Sendable {
            var res: [String]?
            var who: String?
            var purpose: String?
        }
        var held: [Row]?
        var waiting: [Row]?
    }

    struct OnDemand: Decodable, Sendable {
        struct CantWake: Decodable, Sendable { var why: String? }
        var state: String?
        var problem: String?
        var cantWake: CantWake?
    }

    enum PeerState { case running, free, off, trouble }

    // The page's machineState (web/app.js): one state and a few words for it.
    static func state(_ p: Peer) -> (state: PeerState, text: String) {
        if let od = p.ondemand {
            if let problem = od.problem { return (.trouble, "On-demand VM dibs can't use: \(problem)") }
            if od.state == "asleep", let why = od.cantWake?.why { return (.trouble, "Can't wake: \(why)") }
            if let s = od.state, s != "running" { return (.off, s == "asleep" ? "Asleep. A job sent there wakes it." : "On-demand VM, \(s)") }
        }
        if p.lost == true { return (.trouble, "Not reporting for \(Span.of((p.age ?? 0) / 1000))") }
        guard let b = p.board else { return (.off, "Runs an older dibs that doesn't share its jobs") }
        let busy = b.held?.count ?? 0
        return busy > 0 ? (.running, "\(busy) running") : (.free, "Nothing running")
    }

    // What it's running, one line per job: "ios-release: Archive build 214".
    static func running(_ p: Peer) -> [String] {
        (p.board?.held ?? []).map { r in
            let what = r.purpose ?? Jobs.resources(r.res ?? [])
            return r.who.map { "\($0): \(what)" } ?? what
        }
    }

    static func reading(_ p: Peer) -> String {
        var parts: [String] = []
        if let l = p.load { parts.append("load " + String(format: "%.1f", l) + (p.cores.map { " on \($0) cores" } ?? "")) }
        if let m = p.memFree { parts.append("\(Int(m.rounded()))% memory free") }
        if let d = p.diskFree { parts.append("\(Format.gb(d)) disk free") }
        return parts.joined(separator: ", ")
    }

    // MARK: Settings

    struct Settings: Decodable, Sendable {
        var pace: PaceInfo?
        var hours: Hours?
        var hook: GuardStatus?

        enum CodingKeys: String, CodingKey { case pace, hours, hook }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            pace = c.lenient(.pace)
            hours = c.lenient(.hours)
            hook = c.lenient(.hook)
        }
    }

    struct Hours: Decodable, Sendable, Equatable {
        var start: String
        var end: String
    }

    // "09:00-23:00" for POST /api/hours, from the pickers' dates.
    static func hours(from: Date, to: Date, calendar: Calendar = .current) -> String {
        func hm(_ d: Date) -> String {
            let c = calendar.dateComponents([.hour, .minute], from: d)
            return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
        }
        return "\(hm(from))-\(hm(to))"
    }

    // "09:00" as today's date at that time, for a picker.
    static func date(_ hm: String, calendar: Calendar = .current, now: Date = .now) -> Date? {
        let p = hm.split(separator: ":").compactMap { Int($0) }
        guard p.count == 2 else { return nil }
        return calendar.date(bySettingHour: p[0], minute: p[1], second: 0, of: now)
    }

    static func hoursLine(_ h: Hours?) -> String {
        guard let h else { return "Off: agents' questions reach you at any hour." }
        let show = { (s: String) in date(s).map(Format.clock) ?? s }
        return "\(show(h.start)) to \(show(h.end)). Outside them, only urgent questions reach you; the rest wait for the morning."
    }

    // MARK: Signed-in devices

    struct Device: Decodable, Sendable, Identifiable, Hashable {
        var id: String
        var what: String
        var at: Double?
        var seen: Double?
        var remote: Bool?
        var act: Bool?
        var talk: Bool?

        // "remote: dibs app on iPhone, can act" is the device's name between the colon and the comma.
        var name: String {
            guard remote == true, what.hasPrefix("remote: ") else { return what == "web page" ? "This Mac's dibs page" : what }
            let rest = what.dropFirst(8)
            return String(rest[..<(rest.lastIndex(of: ",") ?? rest.endIndex)])
        }

        var level: String {
            guard remote == true else { return "Signed in on the Mac" }
            switch (talk == true, act == true) {
            case (true, true): return "Answers, messages and changes jobs"
            case (true, false): return "Answers and messages"
            case (false, true): return "Changes jobs"
            case (false, false): return "Looks only"
            }
        }
    }

    static func lastSeen(_ d: Device, now: Date = .now) -> String {
        if let s = d.seen { return "Seen \(Span.ago(now.timeIntervalSince(Date(ms: s))))" }
        return d.at.map { "Paired \(Format.stamp(Date(ms: $0), now: now))" } ?? ""
    }

    // This phone's own record on the Mac: the Mac lists devices by the first 8 characters of their id.
    static func isThisPhone(_ d: Device, did: String?) -> Bool {
        guard let did, d.remote == true else { return false }
        return String(did.prefix(8)) == d.id
    }

    // Devices that reach the Mac through the relay, this phone first; the Mac's own sign-ins after.
    static func devices(_ list: [Device], did: String?) -> [Device] {
        list.sorted { a, b in
            let ka = (isThisPhone(a, did: did) ? 0 : a.remote == true ? 1 : 2, -(a.seen ?? a.at ?? 0))
            let kb = (isThisPhone(b, did: did) ? 0 : b.remote == true ? 1 : 2, -(b.seen ?? b.at ?? 0))
            return ka < kb
        }
    }

    // MARK: What only the Mac does

    static let macOnly: [(what: String, why: String)] = [
        ("Pair a phone, browser or machine", "Pairing starts where the code is made, so a lost phone can't add another."),
        ("Install or update the Claude Code hook", "It changes the settings file on the Mac."),
        ("Change the subagent limit or config.json", "Those live in files on the Mac."),
        ("Approve a browser for your dibs account", "It needs the code the browser shows, typed on the Mac."),
        ("Start or stop dibs's services", "They run as the Mac's own user."),
    ]
}
