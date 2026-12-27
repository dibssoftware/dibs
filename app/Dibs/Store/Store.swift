import AppKit
import Observation

// What the app itself keeps: where dibs is, what needs the person (dibs brief), and its own updates.
// Everything about agents and jobs is the page's (Views/PageView.swift).
@MainActor
@Observable
final class Store {
    // The page's four places, by the names they have in its address (web/app.js).
    enum Section: String, Hashable, CaseIterable {
        case home, messages, now, settings

        var title: String {
            switch self {
            case .home: "Home"
            case .messages: "Messages"
            case .now: "Jobs"
            case .settings: "Settings"
            }
        }
    }

    // Often enough while the menu is open to follow what the person just did; otherwise often enough to notify.
    static let openPoll: Duration = .seconds(3)
    static let restPoll: Duration = .seconds(15)
    // Long enough to read a short sentence, short enough not to describe something that moved on.
    static let noticeFor: Duration = .seconds(4)
    static let updateEvery: TimeInterval = 24 * 60 * 60

    let page = Page()
    // Set by a click on a notification; the menu bar item, which outlives the window, opens it (MenuBarLabel).
    var openRequest: Section?

    private(set) var cli: DibsCLI?
    // dibs was found, so there's a page to load.
    var located: Bool { cli?.executable != nil }
    private(set) var version: String?
    private(set) var brief: Brief?
    private(set) var problem: CLIError?
    private(set) var accountList: AccountList?
    private var accountsSupported = true

    // A newer app on dibs.cc, if the daily check found one.
    private(set) var update: UpdateFeed?
    private(set) var updateChecking = false
    // Said in Settings after a check by hand: up to date, or couldn't reach dibs.cc.
    private(set) var updateNote: String?
    private var updateChecked: Date?
    var checkUpdates = UserDefaults.standard.object(forKey: "checkUpdates") as? Bool ?? true {
        didSet {
            UserDefaults.standard.set(checkUpdates, forKey: "checkUpdates")
            if checkUpdates { updateChecked = nil; poke() } else { update = nil }
        }
    }

    // Answered or put away here, until dibs's own list says so too.
    private var gone: Set<String> = []
    private(set) var running: Set<String> = []
    var actionError: String?
    // What the last click in the menu did, for a few seconds.
    private(set) var lastAction: String? {
        didSet {
            guard lastAction != nil else { return }
            actionSeq += 1
            let seq = actionSeq
            Task { [weak self] in
                try? await Task.sleep(for: Self.noticeFor)
                if self?.actionSeq == seq { self?.lastAction = nil }
            }
        }
    }
    private var actionSeq = 0

    // macOS has dibs's notifications turned off, so questions can't reach the person.
    private(set) var notificationsOff = false
    var muted: Set<Alert.Kind> = Set((UserDefaults.standard.stringArray(forKey: "muted") ?? []).compactMap(Alert.Kind.init(rawValue:))) {
        didSet { UserDefaults.standard.set(muted.map(\.rawValue), forKey: "muted") }
    }
    var menuOpen = false { didSet { if menuOpen && !oldValue { poke() } } }

    private let notifier = Notifier()
    private var refreshing = false
    // A refresh asked for while a poll runs (an action's), so the menu ends on what came after it.
    private var refreshAgain = false
    private var loopStarted = false
    private var wake: CheckedContinuation<Void, Never>?
    private var generation = 0

    // MARK: what needs the person

    var needs: [Brief.Need] { (brief?.needs ?? []).filter { !gone.contains($0.id) } }

    // An agent by the name its thread goes by, as on the page.
    func name(_ who: String?) -> String {
        guard let who else { return "An agent" }
        return brief?.threads.first { $0.to == who }?.name ?? who
    }

    var headline: String {
        guard brief != nil else { return "Checking with dibs" }
        return needs.isEmpty ? "Nothing needs you" : "\(needs.count) thing\(needs.count == 1 ? " needs" : "s need") you"
    }

    // The page's own words for the same thing (working() in web/app.js).
    var detail: String {
        guard let threads = brief?.threads else { return "" }
        let n = threads.count, on = threads.count { $0.state != "idle" && $0.state != "ready" }
        if n == 0 { return "No agents are working." }
        if n == 1 { return on == 1 ? "Your agent is working." : "Your agent is done for now." }
        return on == 0 ? "Your agents are all done for now." : on == n ? "Your \(n) agents are working." : "\(on) of your \(n) agents \(on == 1 ? "is" : "are") working."
    }

    // MARK: polling

    func start() {
        guard !loopStarted else { return }
        loopStarted = true
        page.newCode = { [weak self] in await self?.pairCode() }
        page.start = { [weak self] in await self?.startPage() ?? false }
        notifier.onOpen = { [weak self] section in self?.openRequest = section }
        // An answer typed or tapped in the notification, without opening the app.
        notifier.onAnswer = { [weak self] id, text in
            guard let self, let need = self.needs.first(where: { $0.questionId == id }) else { return }
            Task {
                guard !(await self.answer(need, text)), let why = self.actionError else { return }
                // The window may be closed: said there, not later in a stale alert.
                self.actionError = nil
                self.notifier.failed("Your answer to \(self.name(need.who)) wasn't sent", why)
            }
        }
        notifier.start()
        notifier.requestPermission()
        Task { await loop() }
    }

    private func loop() async {
        while true {
            await refresh()
            let pause = menuOpen ? Self.openPoll : Self.restPoll
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                wake = cont
                generation += 1
                let g = generation
                Task { [weak self] in
                    try? await Task.sleep(for: pause)
                    self?.poke(g)
                }
            }
        }
    }

    // Cuts the current pause short. A timer only ends the pause it was started for.
    func poke(_ g: Int? = nil) {
        if let g, g != generation { return }
        wake?.resume()
        wake = nil
    }

    func refresh() async {
        guard !refreshing else { refreshAgain = true; return }
        refreshing = true
        defer { refreshing = false }
        repeat {
            refreshAgain = false
            await poll()
        } while refreshAgain
    }

    private func poll() async {
        if checkUpdates, updateChecked.map({ Date.now.timeIntervalSince($0) > Self.updateEvery }) ?? true {
            updateChecked = .now
            Task { await checkForUpdate() }
        }
        if !located { cli = await DibsCLI.locate() }
        guard let cli else { return }
        do {
            if version == nil { version = try await cli.text(["--version"]) }
            let fresh = try await cli.json(["brief", "--json"], as: Brief.self, timeout: 30)
            brief = fresh
            problem = nil
            gone.formIntersection(fresh.needs.map(\.id))
        } catch let e as CLIError {
            problem = e
            if e.kind == .notInstalled { self.cli = nil }
        } catch {}
        if accountsSupported {
            do { accountList = try await cli.json(["connect", "--accounts", "--json"], as: AccountList.self) }
            catch let e as CLIError where e.kind == .unsupported || e.kind == .failed(2) { accountsSupported = false }
            catch {}
        }
        await notifier.checkAllowed()
        notificationsOff = notifier.allowed == false
        let enabled = Set(Alert.Kind.allCases).subtracting(muted)
        // What dibs asks for itself and what an agent only says; questions with an answer to give go out below.
        let said = needs.filter { $0.kind != "question" }.map { n in
            Alert(kind: n.kind == "disk" ? .disk : n.kind == "halt" || n.kind == "dibs" ? .broken : .question, key: n.id, title: title(n), body: n.words)
        }
        notifier.post(said + (accountList?.alerts ?? []), enabled: enabled)
        notifier.ask(needs.filter { $0.kind == "question" }.map { (need: $0, title: title($0)) }, enabled: enabled.contains(.question))
        NSApp?.dockTile.badgeLabel = needs.isEmpty ? nil : "\(needs.count)"
    }

    // Who, or what: the first line of a need, in the menu and in a notification.
    func title(_ n: Brief.Need) -> String {
        switch n.kind {
        case "disk", "halt", "dibs": n.text ?? "dibs needs you"
        case "question", "ask": "\(name(n.who)) is asking"
        case "poll": "\(name(n.who)) wants your opinion"
        default: "\(name(n.who)) needs you"
        }
    }

    // Quiet when it runs on its own; by hand it says what it found.
    func checkForUpdate(byHand: Bool = false) async {
        guard !updateChecking else { return }
        updateChecking = true
        defer { updateChecking = false }
        if byHand { updateNote = nil }
        do {
            let feed = try await UpdateFeed.fetch()
            update = UpdateFeed.isNewer(feed.version, than: UpdateFeed.running) ? feed : nil
            if byHand && update == nil { updateNote = "You have the newest version." }
        } catch {
            if byHand { updateNote = "Couldn't reach dibs.cc. Check your connection and try again." }
        }
    }

    // MARK: actions

    // The one-time code that signs this window in to the page (dibs pair).
    private func pairCode() async -> String? {
        guard let out = try? await cli?.text(["pair"], owner: true) else { return nil }
        return PairCode(output: out)?.code
    }

    private func startPage() async -> Bool {
        (try? await cli?.text(["service", "install", "web"], owner: true)) != nil
    }

    // True once the question is closed: answered here, or already closed somewhere else (exit 1).
    @discardableResult
    func answer(_ n: Brief.Need, _ text: String) async -> Bool {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, let id = n.questionId else { return false }
        // A message is one argument, and one starting with a dash would read as a flag, so it goes
        // with a space in front, which dibs trims (words() in src/web.mjs).
        let e = await act(["answer", id, text.hasPrefix("-") ? " \(text)" : text], key: n.id, done: "Answered \(name(n.who)): \(text)")
        guard let e else { gone.insert(n.id); return true }
        actionError = plain(e, who: name(n.who))
        guard e.kind == .failed(1) else { return false }
        gone.insert(n.id)
        return true
    }

    // Puts it away here and on their other screens.
    func hide(_ n: Brief.Need) async {
        gone.insert(n.id)
        guard let e = await act(n.kind == "dibs" ? ["alerts", "dismiss", n.id] : ["pending", "clear", n.id], key: n.id, done: "Hidden.") else { return }
        gone.remove(n.id)
        actionError = plain(e, who: nil)
    }

    // dibs halt off: new jobs start again, and every running agent is told.
    func liftHalt() async {
        if let e = await act(["halt", "off"], key: "halt", done: "New jobs start again.") { actionError = plain(e, who: nil) }
    }

    // Runs a command as the person. Returns why it failed, or nil.
    private func act(_ args: [String], key: String, done: String) async -> CLIError? {
        guard let cli else { return CLIError(kind: .notInstalled, message: "dibs isn't installed.") }
        running.insert(key)
        defer { running.remove(key) }
        do {
            _ = try await cli.text(args, owner: true)
            lastAction = done
            await refresh()
            return nil
        } catch let e as CLIError {
            return e
        } catch {
            return CLIError(kind: .failed(1), message: error.localizedDescription)
        }
    }

    // dibs's error, said for the person (ActionText).
    private func plain(_ e: CLIError, who: String?) -> String {
        switch e.kind {
        case .timedOut: "dibs didn't answer in time, so this may not have happened. Try again in a moment."
        case .notInstalled: "dibs isn't installed, so the app can't change anything."
        default: ActionText.plain(e.message, who: who)
        }
    }
}
