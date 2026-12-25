import CryptoKit
import Foundation
import Observation
import UserNotifications

// Everything the screens show, for the Mac picked now, and every call they make.
// Reads poll while the app is open (PhoneApp); writes go out at once and refresh.
@MainActor
@Observable
final class PhoneStore {
    // While the app is open: often enough that an answer shows up while you look.
    static let pollEvery: Duration = .seconds(5)

    enum Connection: Equatable {
        case connecting, ready, offline, unpaired, broken, retrying
    }

    private(set) var macs: [PairedMac]
    private(set) var current: PairedMac?
    private(set) var threads: ThreadList?
    private(set) var questions: QuestionList?
    // The page's board: jobs, a halt, handoffs, and what this phone may do.
    private(set) var board: PageBoard?
    // Each agent's work in plain words (GET /api/agents) and shared work items (GET /api/work);
    // nil from a dibs with neither.
    private(set) var work: WorkList?
    // Polls and needs-you notes waiting on the person (GET /api/pending); nil from a dibs without it.
    private(set) var pendingList: PendingList?
    // What needs the person, as the Mac itself decides it (GET /api/brief); nil from a dibs without it.
    private(set) var brief: Brief?
    private(set) var connection: Connection = .connecting
    private(set) var updated: Date?
    // When the person last opened each thread here, so notes they've seen stop counting.
    private(set) var seen: [String: Double] = [:]
    // What the person sent from here that the Mac's thread doesn't show yet (Outbox).
    private(set) var outbox = Outbox()
    var notice: String?
    // A tapped notification's question or thread, for RootView to open.
    var opening: PushTarget?
    // When the person last had the app open on this Mac: the Inbox catches them up since then.
    private(set) var away: Date?

    private(set) var link: MacLink?
    // Downloads running now (Files.swift): how far along each is, by the file it will be, for the
    // card to show while the person waits, and the work itself, so two asks share one download.
    var loading: [URL: Double] = [:]
    @ObservationIgnored var fetching: [URL: Task<URL, Error>] = [:]
    @ObservationIgnored var prefetching: Task<Void, Never>?
    // Demo data for screenshots (Demo.swift, debug builds only): nothing is read or sent.
    private(set) var demo = false

    init() {
        macs = Keychain.all()
        let pick = UserDefaults.standard.string(forKey: "mac")
        current = macs.first { $0.id == pick } ?? macs.last
        arrived()
        #if DEBUG
        if Demo.load(into: self) { return }
        #endif
        connect()
    }

    // MARK: What the screens list

    var waiting: [Question] { Inbox.questions(questions) }
    var groups: [AgentGroup] { AgentTree.groups(readThreads, desk: threads?.desk) }
    private var readThreads: [AgentThread] { (threads?.threads ?? []).map { $0.hidingRead(at: seen[$0.to]) } }
    // The Inbox: only what the person has to press a button on.
    var needs: Inbox.Needs {
        var n = Inbox.needs(questions, threads: threads?.threads ?? [], seen: seen, board: board, work: work, pending: pendingList, brief: brief)
        n.handoffs.removeAll { hidden.contains($0.id) }
        return n
    }
    // Handoffs the person swiped away on this phone: hidden here, still open for any agent.
    private(set) var hidden: Set<String> = Set(UserDefaults.standard.stringArray(forKey: "hiddenHandoffs") ?? [])

    func hide(_ h: PageBoard.Handoff) {
        hidden.insert(h.id)
        UserDefaults.standard.set(Array(hidden), forKey: "hiddenHandoffs")
    }
    // The one red number: the Inbox's headline, its tab's badge and the app icon's badge.
    var needsCount: Int { needs.count }
    // One row per session, by its work (Picture): live ones, and ended ones for Earlier.
    var agents: (now: [Picture.Agent], earlier: [Picture.Agent]) {
        Picture.list(readThreads, desk: threads?.desk, work: work, questions: questions?.questions ?? [], board: board)
    }
    // Any agent's picture, a helper's too.
    func picture(_ to: String) -> Picture.Agent? {
        guard let t = thread(to) else { return nil }
        let group = groups.first { $0.main?.to == to }
        return Picture.of(t.hidingRead(at: seen[to]), work: work?.agent(to), helpers: group?.subs ?? [], questions: questions?.questions ?? [], board: board)
    }
    // A session's helpers (its subagents), the live ones first.
    func helpers(of to: String) -> [AgentThread] {
        (groups.first { $0.main?.to == to }?.subs ?? []).sorted { ($0.alive ? 0 : 1, -$0.last) < ($1.alive ? 0 : 1, -$1.last) }
    }
    var loaded: Bool { threads != nil }
    func who(_ to: String) -> Inbox.Who {
        var w = Inbox.who(to, desk: threads?.desk)
        w.title = thread(to).flatMap(Describe.headline)
        return w
    }

    // The app came to the front: catch up from when it last left. It left: remember when.
    func arrived() {
        let t = current.map { UserDefaults.standard.double(forKey: "look.\($0.id)") } ?? 0
        away = t > 0 ? Date(timeIntervalSince1970: t) : nil
        #if DEBUG
        if let m = Demo.away { away = Date.now.addingTimeInterval(-m * 60) }
        #endif
    }

    func leaving() {
        guard let mac = current else { return }
        UserDefaults.standard.set(Date.now.timeIntervalSince1970, forKey: "look.\(mac.id)")
    }

    // "OK": the catch-up goes until the next time away.
    func caughtUp() { away = nil }

    var catchUp: CatchUp.Summary? {
        let all = agents
        return CatchUp.summary(since: away, agents: all.now + all.earlier, decisions: needs.decisions).flatMap { $0.isEmpty ? nil : $0 }
    }

    func thread(_ to: String) -> AgentThread? { threads?.threads.first { $0.to == to } }

    // An agent as the person knows it: what it's for ("Safari login fix"), or its name when
    // dibs doesn't know that yet.
    func known(_ who: String) -> String {
        thread(who).flatMap(Describe.headline) ?? Inbox.who(who, desk: threads?.desk).spoken
    }

    func question(_ id: String) -> Question? { questions?.questions.first { $0.id == id } }
    func name(of t: AgentThread) -> String { Inbox.name(of: t, desk: threads?.desk) }

    func conversation(_ to: String) -> [ChatItem] {
        guard let t = thread(to) else { return [] }
        return outbox.conversation(to, agent: t.agent, thread: Inbox.conversation(t, questions: questions?.questions ?? [], desk: threads?.desk))
    }

    // What a screen says about the connection, in the app's own words: nothing the relay
    // sends ever reaches the person as text. nil when all is well.
    struct ConnectionLine: Equatable {
        var text: String
        var detail: String?
        var retry = true
        // What to run on the Mac about it, offered to copy, never written into the sentence.
        var command: String? = nil
    }

    var connectionLine: ConnectionLine? {
        switch connection {
        case .ready: nil
        case .connecting: threads == nil ? ConnectionLine(text: "Connecting to \(current?.title ?? "your Mac").", retry: false) : nil
        case .retrying: ConnectionLine(text: "Can't reach \(current?.title ?? "your Mac") right now.", detail: "Trying again on its own. What's here may be out of date.")
        case .offline: ConnectionLine(text: "\(current?.title ?? "Your Mac") isn't connected.",
                                      detail: "It may be asleep or offline.", command: "dibs service status relay")
        case .unpaired: ConnectionLine(text: "\(current?.title ?? "Your Mac") doesn't know this phone anymore.",
                                       detail: "Pair again from the Mac.", retry: false, command: "dibs pair --remote --allow-talk")
        case .broken: ConnectionLine(text: "The connection failed a security check, so this phone dropped it. Nothing was sent.",
                                     detail: "It tries again with new keys.")
        }
    }

    // What the Mac lets this phone do. Until the board is read, it's taken to look only.
    var level: Level {
        Level.of(canAct: board?.canAct ?? false, canTalk: board?.canTalk ?? false,
                 hasKey: current?.talkPub != nil || current?.talkSoftware != nil)
    }

    // What this phone can't do, in one line, or nil when it can answer and message.
    var talkLine: String? { level.limit }
    var canTalk: Bool { level.canTalk }

    // MARK: Reading

    // Polls until the task is cancelled (the app goes to the background or the Mac changes).
    func poll() async {
        await link?.retrySoon()
        // A demo (screenshots) or a test run never asks for notifications: the prompt would
        // cover the screen, and an unanswered one stays queued for the next launch.
        if !demo && ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil {
            await Push.start()
            await signUpForPush()
        }
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(for: Self.pollEvery)
        }
    }

    func refresh() async {
        guard let link, let mac = current else { return }
        do {
            async let b = link.call("GET", "/api/board?posts=0")
            async let t = link.call("GET", "/api/threads")
            async let q = link.call("GET", "/api/questions")
            let (br, tr, qr) = try await (b, t, q)
            guard mac.id == current?.id else { return }
            if br.status == 200, let read = try? JSONDecoder().decode(PageBoard.self, from: br.json) { took(read, for: mac) }
            if tr.status == 200 {
                threads = try? JSONDecoder().decode(ThreadList.self, from: tr.json)
                settleOutbox()
                prefetch()
            }
            if qr.status == 200 { questions = try? JSONDecoder().decode(QuestionList.self, from: qr.json) }
            connection = .ready
            updated = Date()
            // Each agent's work (/api/agents) and shared work items (/api/work). A dibs without them
            // answers 404 or refuses: the screens fall back to the threads and the board.
            async let pe = try? link.call("GET", "/api/pending")
            async let ag = try? link.call("GET", "/api/agents")
            async let wi = try? link.call("GET", "/api/work")
            async let bf = try? link.call("GET", "/api/brief")
            let (a, w, p, f) = await (ag, wi, pe, bf)
            if mac.id == current?.id {
                // No answer this time: what it said last stands. An older dibs refuses the call, and then there's none.
                if let f { brief = f.status == 200 ? (try? JSONDecoder().decode(Brief.self, from: f.json)) ?? brief : nil }
                pendingList = p.flatMap { $0.status == 200 ? try? JSONDecoder().decode(PendingList.self, from: $0.json) : nil }
                var list = a.flatMap { $0.status == 200 ? try? JSONDecoder().decode(WorkList.self, from: $0.json) : nil } ?? WorkList()
                if let w, w.status == 200, let items = try? JSONDecoder().decode(WorkList.self, from: w.json) { list.items = items.items }
                work = a?.status == 200 || !list.items.isEmpty ? list : nil
            }
            badge()
        } catch let e as RelayError {
            guard mac.id == current?.id else { return }
            connection = switch e.code {
            case .offline: .offline
            case .unpaired: .unpaired
            case .impostor, .tampered: .broken
            default: .retrying
            }
        } catch {
            connection = .retrying
        }
    }

    // Pull to refresh: try now even if the last attempt is still backing off.
    func refreshNow() async {
        guard !demo else { return }
        await link?.retrySoon()
        await refresh()
    }

    // The board, and the Mac's name from it (the page's board says `name`; this read `me.name`
    // before, which it never sends, so every Mac stayed "Mac" and its fingerprint).
    private func took(_ b: PageBoard, for mac: PairedMac) {
        board = b
        if let name = b.name, name != mac.macName {
            var m = mac
            m.macName = name
            save(m)
        }
    }

    // MARK: Acting (jobs: no Face ID, a device paired with --allow-actions)

    // A job action from the Jobs screen. true when the Mac did it.
    func act(_ a: Jobs.Action, on j: PageBoard.Job) async -> Bool {
        guard level.canAct, let link else {
            notice = Level.look.limit
            return false
        }
        if demo { return true }
        let (path, body) = a.call(j)
        do {
            let r = try await link.call("POST", path, body: body)
            if r.status == 200 {
                await refresh()
                return true
            }
            let said = (try? JSONSerialization.jsonObject(with: r.json) as? [String: Any])?["error"] as? String
            notice = said ?? "Your Mac refused that (\(r.status))."
        } catch let e as RelayError {
            notice = e.code == .timeout ? "Your Mac didn't answer in time. Look at the job again before trying twice." : "Couldn't reach your Mac. Nothing changed."
        } catch {
            notice = "Couldn't reach your Mac. Nothing changed."
        }
        return false
    }

    // MARK: Any read or action the page has (the screens past the three the app polls)

    // A read the page makes, decoded: the Mac's stats, history, schedule, machines, settings,
    // progress posts, paired devices. nil when it couldn't be read; the reason is in `notice`
    // only when asked (loud), since most of these refresh quietly.
    func read<T: Decodable>(_ type: T.Type, _ path: String, loud: Bool = false) async -> T? {
        if demo {
            #if DEBUG
            return Demo.fixture(path).flatMap { try? JSONDecoder().decode(T.self, from: Data($0.utf8)) }
            #else
            return nil
            #endif
        }
        guard let link else { return nil }
        do {
            let r = try await link.call("GET", path)
            if r.status == 200 { return try? JSONDecoder().decode(T.self, from: r.json) }
            if loud { notice = Self.said(r.json) ?? "Your Mac couldn't read that (\(r.status))." }
        } catch {
            if loud { notice = "Couldn't reach your Mac." }
        }
        return nil
    }

    // An action that needs a device paired with --allow-actions and no Face ID: settings, alerts,
    // a scheduled run. true when the Mac did it; what it said back in `lastSaid`.
    private(set) var lastSaid: String?

    func post(_ path: String, _ body: [(String, JS)] = []) async -> Bool {
        guard level.canAct, let link else {
            notice = Level.look.limit
            return false
        }
        if demo { return true }
        do {
            let r = try await link.call("POST", path, body: .object(body))
            if r.status == 200 {
                lastSaid = (try? JSONSerialization.jsonObject(with: r.json) as? [String: Any])?["said"] as? String
                await refresh()
                return true
            }
            notice = Self.said(r.json) ?? "Your Mac refused that (\(r.status))."
        } catch let e as RelayError {
            notice = e.code == .timeout ? "Your Mac didn't answer in time. Check before trying again." : "Couldn't reach your Mac. Nothing changed."
        } catch {
            notice = "Couldn't reach your Mac. Nothing changed."
        }
        return false
    }

    // What reaches every agent, and what only a Face ID'd phone may do: message everyone, hold
    // new jobs, lift the hold, sign a device out.
    func tellAll(_ text: String) async -> Bool { await talk("/api/tell/all", [("text", .string(text))]) }

    func halt(for span: String?, reason: String?) async -> Bool {
        var body: [(String, JS)] = []
        if let span { body.append(("for", .string(span))) }
        if let reason, !reason.isEmpty { body.append(("reason", .string(reason))) }
        return await talk("/api/halt", body)
    }

    func liftHalt() async -> Bool { await talk("/api/halt/off", []) }

    func signOut(device id: String) async -> Bool { await talk("/api/pair/revoke", [("id", .string(id))]) }

    static func said(_ json: Data) -> String? {
        (try? JSONSerialization.jsonObject(with: json) as? [String: Any])?["error"] as? String
    }

    // MARK: Talking (answer, dismiss, tell: each signed with the talk key)

    func answer(_ q: Question, _ text: String) async -> Bool {
        await talk("/api/questions/\(q.id)/answer", TalkSigner.answer(text, asked: q.text))
    }

    func dismiss(_ q: Question) async -> Bool {
        await talk("/api/questions/\(q.id)/dismiss", [])
    }

    func tell(_ to: String, _ text: String) async -> Bool {
        await talk("/api/tell", [("to", .string(to)), ("text", .string(text))])
    }

    // An option under one of the agent's messages: sent as the person's words. The engine's
    // `answers` on /api/tell names a question id (it answers that question), so a plain message's
    // option goes without it; the conversation ties the reply to its message by its words.
    func reply(_ to: String, option: String, answering messageId: String?) {
        send(to, option)
    }

    // A vote on a poll, as dibs poll vote. Through the relay a signed body is flat strings, so the
    // options go as one string, a choice a line.
    func vote(_ poll: Poll, _ options: [String]) async -> Bool {
        await talk("/api/vote", [("poll", .string(poll.id)), ("options", .string(options.joined(separator: "\n")))])
    }

    // A needs-you note the person has dealt with. Clearing is a talk call, as an answer is.
    func clear(_ item: PendingItem) async -> Bool {
        await talk("/api/pending/clear", [("id", .string(item.id))])
    }

    // Work nobody took: hand it to an agent (a message saying take it), or drop it.
    func give(_ h: PageBoard.Handoff, to agent: String) async -> Bool {
        let id = h.id.hasPrefix("w") || h.id.hasPrefix("h") ? h.id : "h\(h.id)"
        return await tell(agent, "Please take \(id), \"\(h.title)\". Claim it with dibs work claim \(id).")
    }

    func drop(_ h: PageBoard.Handoff) async -> Bool {
        await post("/api/work/\(h.id)/drop")
    }

    // MARK: Decisions an agent made without the person (pinned in its conversation)

    // Its open decisions: the two-way questions its thread shows it settled in the last day, less
    // those the person said were fine on this phone. The engine's /api/decisions is the pending
    // list (questions, polls, needs-you notes), not these, so they're worked out here.
    func decisions(_ to: String) async -> [OpenDecision] {
        localDecisions(to)
    }

    func localDecisions(_ to: String) -> [OpenDecision] {
        guard let t = thread(to) else { return [] }
        return Inbox.decisions([t], questions: questions?.questions ?? [], seen: [:]).filter { !$0.pending && !finedDecisions.contains($0.id) }
            .map { OpenDecision(id: $0.id, text: $0.text, chose: $0.chose, why: $0.why, at: $0.at) }
    }

    private(set) var finedDecisions: Set<String> = Set(UserDefaults.standard.stringArray(forKey: "fined") ?? [])

    // Fine: looked at. It changes nothing the agent does, so it's kept on this phone; the engine's
    // clear dismisses pending questions, which would end a waiting agent's wait.
    func fine(_ d: OpenDecision) async {
        finedDecisions.insert(d.id)
        UserDefaults.standard.set(Array(finedDecisions), forKey: "fined")
    }

    // MARK: Seen

    // Messages the person has had on screen a second with the app in front: the Mac marks them seen,
    // which is what stops an agent sending the same thing again. Each id once.
    private var sentSeen: Set<String> = []

    func saw(_ to: String, ids: [String]) {
        let fresh = ids.filter { !sentSeen.contains("\(to)|\($0)") }
        guard !fresh.isEmpty else { return }
        for i in fresh { sentSeen.insert("\(to)|\(i)") }
        guard !demo, level.marksRead, let link else { return }
        // The engine marks the thread read up to now, which marks every line on screen seen.
        Task { _ = try? await link.call("POST", "/api/seen", body: .object([("to", .string(to))])) }
    }

    // The app icon's badge is the Inbox's count, as the tab's is.
    private func badge() {
        guard !demo else { return }
        let n = needsCount
        Task { try? await UNUserNotificationCenter.current().setBadgeCount(n) }
    }

    // MARK: Runs and files

    func run(_ id: Int) async -> RunDetail? {
        if let r = await read(RunDetail.self, "/api/runs/\(id)") { return r }
        guard let r = board?.recent.first(where: { $0.id == id }) else { return nil }
        let said = work?.agents.lazy.flatMap(\.results).first { $0.run == id }?.text
        return RunDetail(recent: r, outcome: said ?? Outcome.sentence(r))
    }

    // Opening a thread marks it read on this phone, and on the Mac too when this phone may
    // act: /api/read tells no agent anything, so it needs no Face ID.
    func opened(_ to: String) {
        guard let t = thread(to), let mac = current else { return }
        let unread = t.unread > 0 && seen[to].map { t.last > $0 } ?? true
        seen[to] = t.last
        UserDefaults.standard.set(seen, forKey: "seen.\(mac.id)")
        guard unread, level.marksRead, let link, !demo else { return }
        Task { _ = try? await link.call("POST", "/api/read", body: .object([("to", .string(to))])) }
    }

    private func talk(_ path: String, _ body: [(String, JS)], quiet: Bool = false) async -> Bool {
        let why = await signed(path, body)
        if why == nil {
            await refresh()
            return true
        }
        if !quiet, let why { notice = why }
        return false
    }

    // A call signed with the talk key (Face ID). nil when the Mac did it, else why not, in the app's words.
    private func signed(_ path: String, _ body: [(String, JS)]) async -> String? {
        if demo {
            #if DEBUG
            if Demo.send == "slow" { try? await Task.sleep(for: .seconds(60)) }
            if Demo.send == "fail" { return "Couldn't reach your Mac. Nothing was sent." }
            #endif
            return canTalk ? nil : talkLine ?? "This phone can read but not reply."
        }
        guard canTalk, let link, let mac = current,
              let key = mac.talkKey(context: LAContextBox(context: TalkAuth.context())) else {
            return talkLine ?? "This phone can read but not reply."
        }
        do {
            let did = mac.record.did
            // Face ID blocks the thread that asks for it, so the signing runs off the main one.
            let signed = try await Task.detached { try TalkSigner.signed(body, key: key, did: did, method: "POST", path: path) }.value
            let r = try await link.call("POST", path, body: signed)
            if r.status == 200 { return nil }
            let said = (try? JSONSerialization.jsonObject(with: r.json) as? [String: Any])?["error"] as? String
            return said ?? "Your Mac refused that (\(r.status))."
        } catch let e as RelayError {
            return e.code == .timeout ? "Your Mac didn't answer in time. It may still have gone through: check before sending again." : "Couldn't reach your Mac. Nothing was sent."
        } catch {
            TalkAuth.forget()
            return "Face ID didn't go through, so nothing was sent."
        }
    }

    // MARK: Sending a message (Outbox)

    // The person's message to an agent: on screen at once as Sending, the field free for the next
    // one; Delivered once the Mac has it, or Not sent with its words kept. Only the thread is read
    // again after it, in the background.
    func send(_ to: String, _ text: String) {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        let m = outbox.add(to: to, text: words, at: Date.now.timeIntervalSince1970 * 1000)
        saveOutbox()
        deliver(m)
    }

    func retry(_ id: String) {
        guard let m = outbox.retry(id) else { return }
        deliver(m)
    }

    // A message that wasn't sent, off the conversation: its words, for the field.
    func unsend(_ id: String) -> String? {
        let words = outbox.remove(id)
        saveOutbox()
        return words
    }

    private func deliver(_ m: Outbox.Message) {
        Task {
            if let why = await signed("/api/tell", [("to", .string(m.to)), ("text", .string(m.text))]) {
                outbox.failed(m.id, why: why)
            } else {
                outbox.delivered(m.id)
                await refreshThreads()
            }
            saveOutbox()
        }
    }

    // Only the threads: what a message just sent changes.
    func refreshThreads() async {
        guard !demo, let link, let mac = current else { return }
        guard let r = try? await link.call("GET", "/api/threads"), r.status == 200, mac.id == current?.id,
              let list = try? JSONDecoder().decode(ThreadList.self, from: r.json) else { return }
        threads = list
        settleOutbox()
        prefetch()
    }

    private func settleOutbox() {
        let before = outbox
        for to in Set(outbox.messages.map(\.to)) {
            guard let t = thread(to) else { continue }
            outbox.settle(to, thread: Inbox.conversation(t, questions: questions?.questions ?? [], desk: threads?.desk))
        }
        if outbox != before { saveOutbox() }
    }

    private func saveOutbox() {
        guard let mac = current, !demo else { return }
        UserDefaults.standard.set(try? JSONEncoder().encode(outbox), forKey: "outbox.\(mac.id)")
    }

    private func loadOutbox() {
        outbox = current.flatMap { UserDefaults.standard.data(forKey: "outbox.\($0.id)") }
            .flatMap { try? JSONDecoder().decode(Outbox.self, from: $0) } ?? Outbox()
        outbox.reopened()
    }

    #if DEBUG
    func showDemo(mac: PairedMac?, threads: ThreadList?, questions: QuestionList?, board: PageBoard?, work: WorkList? = nil, connection: Connection) {
        demo = true
        self.work = work
        macs = mac.map { [$0] } ?? []
        current = mac
        self.threads = threads
        self.questions = questions
        self.board = board
        self.connection = connection
        updated = Date()
        outbox = Demo.outbox()
    }
    #endif

    // MARK: Macs

    func pair(_ pairLink: PairLink) async throws {
        // Only a link from --allow-talk asks for a talking key; any other pairs a phone that reads.
        let talk = pairLink.talk ? try Self.makeTalkKey() : nil
        // The Mac's records name the phone by this, from a fixed list (docs/relay.md).
        let (mac, session) = try await MacLink.pair(pairLink, name: "dibs app on iPhone", talk: talk?.key, talkStore: (talk?.blob, talk?.software))
        save(mac)
        select(mac.id, session: session)
    }

    func pair(code: String) async throws {
        try await pair(try await CodeBoxes.shared.link(for: code))
    }

    func select(_ mid: String, session: Session? = nil) {
        guard let m = macs.first(where: { $0.id == mid }) else { return }
        current = m
        UserDefaults.standard.set(mid, forKey: "mac")
        arrived()
        connect(session: session)
    }

    // Forgets the Mac on this phone. The Mac still lists the device until
    // dibs pair --revoke removes it there.
    func forget(_ mid: String) {
        Keychain.remove(mid)
        Push.forget(mid)
        UserDefaults.standard.removeObject(forKey: "seen.\(mid)")
        macs.removeAll { $0.id == mid }
        if current?.id == mid {
            current = macs.last
            UserDefaults.standard.set(current?.id, forKey: "mac")
            connect()
        }
    }

    // MARK: Notifications (Push.swift)

    // Gives the Mac this phone's APNs token and its key for that Mac, once per token. The relay
    // learns the token from the next connection's hello, so this one ends.
    func signUpForPush() async {
        guard let link, let mac = current, let body = Push.signUp(mid: mac.id, did: mac.record.did),
              let r = try? await link.call("POST", "/api/push", body: body), r.status == 200 else { return }
        Push.signedUp(mid: mac.id, did: mac.record.did)
        await link.close()
    }

    func open(_ t: PushTarget) {
        if t.mid != current?.id, macs.contains(where: { $0.id == t.mid }) { select(t.mid) }
        opening = t
    }

    private func save(_ mac: PairedMac) {
        Keychain.save(mac)
        if let i = macs.firstIndex(where: { $0.id == mac.id }) { macs[i] = mac } else { macs.append(mac) }
        if current?.id == mac.id { current = mac }
    }

    private func connect(session: Session? = nil) {
        let old = link
        Task { await old?.close() }
        threads = nil
        questions = nil
        board = nil
        work = nil
        brief = nil
        connection = .connecting
        link = current.map { MacLink(mac: $0, session: session) }
        seen = current.flatMap { UserDefaults.standard.dictionary(forKey: "seen.\($0.id)") as? [String: Double] } ?? [:]
        loadOutbox()
    }

    // The talk key for a new pairing: in the Secure Enclave behind Face ID. The Simulator
    // has no enclave, so there it's a software key, never on a phone.
    private static func makeTalkKey() throws -> (key: TalkKey, blob: Data?, software: Data?) {
        #if targetEnvironment(simulator)
        let k = P256.Signing.PrivateKey()
        return (SoftwareTalkKey(key: k), nil, k.rawRepresentation)
        #else
        let k = try EnclaveTalkKey.make()
        return (k, k.blob, nil)
        #endif
    }
}
