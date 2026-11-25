import CryptoKit
import Foundation
import Observation

// Everything the screens show, for the Mac picked now, and every call they make.
// Reads poll while the app is open (PhoneApp); writes go out at once and refresh.
@MainActor
@Observable
final class PhoneStore {
    // While the app is open: often enough that an answer shows up while you look.
    static let pollEvery: Duration = .seconds(5)
    // The board is only read for the Mac's name and what this phone may do.
    private static let boardEvery: TimeInterval = 60

    enum Connection: Equatable {
        case connecting, ready, offline, unpaired, broken, retrying
    }

    // What the Mac lets this phone do (the board's caller fields).
    struct Access: Equatable {
        var canAct = false
        var canTalk = false
    }

    private(set) var macs: [PairedMac]
    private(set) var current: PairedMac?
    private(set) var threads: ThreadList?
    private(set) var questions: QuestionList?
    private(set) var access = Access()
    private(set) var connection: Connection = .connecting
    private(set) var updated: Date?
    // When the person last opened each thread here, so notes they've seen stop counting.
    private(set) var seen: [String: Double] = [:]
    var notice: String?

    private var link: MacLink?
    private var boardRead = Date.distantPast

    init() {
        macs = Keychain.all()
        let pick = UserDefaults.standard.string(forKey: "mac")
        current = macs.first { $0.id == pick } ?? macs.last
        connect()
    }

    // MARK: What the screens list

    var waiting: [Question] { Inbox.questions(questions) }
    var notes: [Inbox.Note] { Inbox.unreadNotes(threads?.threads ?? [], questions: questions?.questions ?? [], seen: seen) }
    var agents: [AgentThread] { Inbox.agents(threads?.threads ?? []) }
    var needsCount: Int { waiting.count + notes.count }

    func thread(_ to: String) -> AgentThread? { threads?.threads.first { $0.to == to } }
    func question(_ id: String) -> Question? { questions?.questions.first { $0.id == id } }
    func name(of t: AgentThread) -> String { Inbox.name(of: t, desk: threads?.desk) }

    func conversation(_ to: String) -> [ChatItem] {
        guard let t = thread(to) else { return [] }
        return Inbox.conversation(t, questions: questions?.questions ?? [], desk: threads?.desk)
    }

    // The one line a screen shows about the connection, in the app's own words: nothing
    // the relay sends ever reaches the person as text.
    var connectionLine: String? {
        switch connection {
        case .ready: nil
        case .connecting: threads == nil ? "Connecting to your Mac." : nil
        case .retrying: "Can't reach your Mac right now. Trying again."
        case .offline: "Your Mac isn't connected. Is the relay running there? (dibs service status relay)"
        case .unpaired: "Your Mac doesn't know this phone anymore. Pair again with dibs pair --remote --allow-talk."
        case .broken: "Something between this phone and your Mac failed a security check, so the connection was dropped. Nothing was sent."
        }
    }

    // What this phone can't do, in one line, or nil when it can answer and message.
    var talkLine: String? {
        let hasKey = current?.talkPub != nil || current?.talkSoftware != nil
        if access.canTalk && hasKey { return nil }
        return "This phone can only read. To answer and message agents from it, run dibs pair --remote --allow-talk on your Mac and pair again."
    }

    var canTalk: Bool { talkLine == nil }

    // MARK: Reading

    // Polls until the task is cancelled (the app goes to the background or the Mac changes).
    func poll() async {
        await link?.retrySoon()
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(for: Self.pollEvery)
        }
    }

    func refresh() async {
        guard let link, let mac = current else { return }
        do {
            if Date().timeIntervalSince(boardRead) > Self.boardEvery { try await readBoard(link, mac) }
            async let t = link.call("GET", "/api/threads")
            async let q = link.call("GET", "/api/questions")
            let (tr, qr) = try await (t, q)
            guard mac.id == current?.id else { return }
            if tr.status == 200 { threads = try? JSONDecoder().decode(ThreadList.self, from: tr.json) }
            if qr.status == 200 { questions = try? JSONDecoder().decode(QuestionList.self, from: qr.json) }
            connection = .ready
            updated = Date()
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
        await link?.retrySoon()
        boardRead = .distantPast
        await refresh()
    }

    private func readBoard(_ link: MacLink, _ mac: PairedMac) async throws {
        let r = try await link.call("GET", "/api/board?posts=0")
        guard r.status == 200, let b = try? JSONSerialization.jsonObject(with: r.json) as? [String: Any] else { return }
        boardRead = Date()
        access = Access(canAct: b["canAct"] as? Bool ?? false, canTalk: b["canTalk"] as? Bool ?? false)
        if let name = (b["me"] as? [String: Any])?["name"] as? String, !name.isEmpty, name != mac.macName {
            var m = mac
            m.macName = name
            save(m)
        }
    }

    // MARK: Talking (answer, dismiss, tell, read: each signed with the talk key)

    func answer(_ q: Question, _ text: String) async -> Bool {
        await talk("/api/questions/\(q.id)/answer", [("text", .string(text))])
    }

    func dismiss(_ q: Question) async -> Bool {
        await talk("/api/questions/\(q.id)/dismiss", [])
    }

    func tell(_ to: String, _ text: String) async -> Bool {
        let ok = await talk("/api/tell", [("to", .string(to)), ("text", .string(text))])
        // Writing back means it's been read, here and on the Mac.
        if ok, thread(to)?.unread ?? 0 > 0 { _ = await talk("/api/read", [("to", .string(to))], quiet: true) }
        return ok
    }

    // Opening a thread marks it read on this phone. The Mac hears it with the next
    // message sent there, so opening one never asks for Face ID.
    func opened(_ to: String) {
        guard let t = thread(to), let mac = current else { return }
        seen[to] = t.last
        UserDefaults.standard.set(seen, forKey: "seen.\(mac.id)")
    }

    private func talk(_ path: String, _ body: [(String, JS)], quiet: Bool = false) async -> Bool {
        guard canTalk, let link, let mac = current,
              let key = mac.talkKey(context: LAContextBox(context: TalkAuth.context())) else {
            if !quiet { notice = talkLine }
            return false
        }
        do {
            let did = mac.record.did
            // Face ID blocks the thread that asks for it, so the signing runs off the main one.
            let signed = try await Task.detached { try TalkSigner.signed(body, key: key, did: did, method: "POST", path: path) }.value
            let r = try await link.call("POST", path, body: signed)
            if r.status == 200 {
                await refresh()
                return true
            }
            let said = (try? JSONSerialization.jsonObject(with: r.json) as? [String: Any])?["error"] as? String
            if !quiet { notice = said ?? "Your Mac refused that (\(r.status))." }
        } catch let e as RelayError {
            if !quiet { notice = e.code == .timeout ? "Your Mac didn't answer in time. It may still have gone through: check before sending again." : "Couldn't reach your Mac. Nothing was sent." }
        } catch {
            TalkAuth.forget()
            if !quiet { notice = "Face ID didn't go through, so nothing was sent." }
        }
        return false
    }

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
        connect(session: session)
    }

    // Forgets the Mac on this phone. The Mac still lists the device until
    // dibs pair --revoke removes it there.
    func forget(_ mid: String) {
        Keychain.remove(mid)
        UserDefaults.standard.removeObject(forKey: "seen.\(mid)")
        macs.removeAll { $0.id == mid }
        if current?.id == mid {
            current = macs.last
            UserDefaults.standard.set(current?.id, forKey: "mac")
            connect()
        }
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
        access = Access()
        boardRead = .distantPast
        connection = .connecting
        link = current.map { MacLink(mac: $0, session: session) }
        seen = current.flatMap { UserDefaults.standard.dictionary(forKey: "seen.\($0.id)") as? [String: Double] } ?? [:]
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
