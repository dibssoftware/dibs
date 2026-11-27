import SwiftUI

@main
struct PhoneApp: App {
    @UIApplicationDelegateAdaptor(PhoneDelegate.self) private var delegate
    @State private var store: PhoneStore
    @State private var nav = Navigator()

    init() {
        Typeface.register()
        _store = State(initialValue: PhoneStore())
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .environment(nav)
                .font(Typeface.body)
                // Ink for links, picks and the tab bar; red only for what needs the person.
                .tint(Palette.ink)
                #if DEBUG
                // Screenshots in dark mode: this simulator's outer screen ignores the system setting.
                .preferredColorScheme(Demo.dark ? .dark : nil)
                // DIBS_DEMO_IPAD: the iPad's split layout, since this Mac's only simulator runtime takes no iPad.
                .modifier(DemoWidth())
                #endif
                .onAppear { delegate.store = store }
        }
        // iPadOS lists these in its menu bar and the hold-Command overlay.
        .commands { KeyCommands(nav: nav, store: store) }
    }
}

#if DEBUG
private struct DemoWidth: ViewModifier {
    func body(content: Content) -> some View {
        if Demo.ipad { content.environment(\.horizontalSizeClass, .regular) } else { content }
    }
}
#endif

enum Route: Hashable {
    case thread(String)
    case question(String)
    // A question opened from a notification's button: that choice picked, waiting for Face ID.
    case picked(String, String)
    case run(Int)
    case between
    case queue
    case history
    case helpers(String)
    case folder(Attachment, String)
    case reader(Attachment)
    case table(Attachment)
}

// Where the person is: the tab, each tab's stack on a phone, each column's pick on an iPad, and
// the last key pressed for the screen in front to act on.
@MainActor
@Observable
final class Navigator {
    enum Tab: Hashable { case inbox, agents, mac, agent(String) }
    enum Key: Equatable { case up, down, open, send, seen, look, find }

    var tab: Tab = .inbox
    var inboxPath: [Route] = []
    var agentsPath: [Route] = []
    var macPath: [Route] = []
    // The iPad's picks: an Inbox row, an agent, a Mac section.
    var inboxPick: String?
    var agentPick: String?
    var macPick: MacSection?
    var inspector = true
    var composing = false
    var searching = false
    // The newest key, with a count so the same key twice is two presses.
    struct Press: Equatable {
        var key: Key
        var n: Int
    }

    private(set) var pressed: Press?

    func press(_ k: Key) { pressed = Press(key: k, n: (pressed?.n ?? 0) + 1) }

    // The agent whose conversation is in front, for the keys that act on it.
    var openAgent: String? {
        if case .agent(let to) = tab { return to }
        if tab == .agents, let pick = agentPick { return pick }
        if case .thread(let to)? = (tab == .inbox ? inboxPath : agentsPath).last { return to }
        return nil
    }
}

struct KeyCommands: Commands {
    let nav: Navigator
    let store: PhoneStore

    var body: some Commands {
        CommandMenu("Go") {
            Button("Inbox") { nav.tab = .inbox }.keyboardShortcut("1")
            Button("Agents") { nav.tab = .agents }.keyboardShortcut("2")
            Button("Mac") { nav.tab = .mac }.keyboardShortcut("3")
            Divider()
            Button("Next") { nav.press(.down) }.keyboardShortcut(.downArrow, modifiers: [])
            Button("Previous") { nav.press(.up) }.keyboardShortcut(.upArrow, modifiers: [])
            Button("Next") { nav.press(.down) }.keyboardShortcut("j", modifiers: [])
            Button("Previous") { nav.press(.up) }.keyboardShortcut("k", modifiers: [])
            Button("Open") { nav.press(.open) }.keyboardShortcut(.return, modifiers: [])
            Divider()
            Button("Search") { nav.tab = .agents; nav.searching = true }.keyboardShortcut("f")
            Button("Refresh") { Task { await store.refreshNow() } }.keyboardShortcut("r")
        }
        CommandMenu("Agent") {
            Button("New Message") { nav.composing = true }.keyboardShortcut("n")
            Button("Send or Answer") { nav.press(.send) }.keyboardShortcut(.return)
            Button(nav.inspector ? "Hide Details" : "Show Details") { nav.inspector.toggle() }.keyboardShortcut("i")
            Button("Mark as Seen") { nav.press(.seen) }.keyboardShortcut("a", modifiers: [.command, .shift])
            Button("Quick Look") { nav.press(.look) }.keyboardShortcut(.space, modifiers: [])
        }
    }
}

struct RootView: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav
    @Environment(\.scenePhase) private var phase
    @Environment(\.horizontalSizeClass) private var width
    #if DEBUG
    @State private var demoLive = false
    #endif
    @State private var opened = false

    var body: some View {
        Group {
            if store.current == nil {
                PairView()
            } else {
                tabs
            }
        }
        // Reads only while the app is in front; a new Mac starts a new loop.
        .task(id: PollKey(active: phase == .active, mac: store.current?.id)) {
            if phase == .active { await store.poll() }
        }
        #if DEBUG
        .task { openDemo() }
        .fullScreenCover(isPresented: $demoLive) { LivePreview() }
        .dynamicTypeSize(Demo.big ? DynamicTypeSize.accessibility2 ... DynamicTypeSize.accessibility2 : DynamicTypeSize.xSmall ... DynamicTypeSize.accessibility5)
        #endif
        .onChange(of: phase) { _, p in
            if p == .active { store.arrived() } else if p == .background { store.leaving() }
        }
        // The app opens on the Inbox when it has something, else on Agents.
        .onChange(of: store.loaded) { _, loaded in
            guard loaded, !opened else { return }
            opened = true
            #if DEBUG
            if Demo.open != nil { return }
            #endif
            if store.needsCount == 0 && store.catchUp == nil && nav.tab == .inbox { nav.tab = .agents }
        }
        .onChange(of: store.opening) { _, t in
            guard let t else { return }
            store.opening = nil
            nav.tab = .inbox
            nav.inboxPath = if let q = t.question { [t.pick.map { .picked(q, $0) } ?? .question(q)] } else { t.thread.map { [.thread($0)] } ?? [] }
        }
        .sheet(isPresented: Binding(get: { nav.composing }, set: { nav.composing = $0 })) { ComposeSheet(to: nav.openAgent) }
        // ⌘⇧A: the agent in front, or the one picked in the list, marked seen.
        .onChange(of: nav.pressed) { _, p in
            if p?.key == .seen, let to = nav.openAgent { store.opened(to) }
        }
    }

    @AppStorage(LiveRunning.setting) private var liveOn = true

    private struct LiveKey: Hashable {
        var agent: String?
        var now: String?
        var plan: String?
        var others: Int
        var mac: String?
        var on: Bool
        var tick: Int
    }

    private struct PollKey: Hashable {
        var active: Bool
        var mac: String?
    }

    private var tabs: some View {
        @Bindable var nav = nav
        let all = store.agents
        let lead = Picture.lead(all.now)
        return TabView(selection: $nav.tab) {
            // One word each (the owner's rule, 2026-11-25), and the Mac's tab says Mac whatever the
            // Mac is called.
            Tab("Inbox", systemImage: "tray", value: Navigator.Tab.inbox) { InboxTab() }
                .badge(store.needsCount)
            // The dibs ticket, the app's own mark (the owner's pick over person.2).
            Tab("Agents", image: "TabTicket", value: Navigator.Tab.agents) { AgentsTab() }
            Tab("Mac", systemImage: "desktopcomputer", value: Navigator.Tab.mac) { MacTab() }
                .badge(store.board?.alertCount ?? 0)
            // The iPad's sidebar lists each live session by what it's for; picking one opens its conversation.
            // Only on an iPad: on a phone the section (even empty) and the sidebar style lost the
            // tab bar altogether (build 11, "Where my tabs at").
            if Self.pad {
            TabSection("Agents") {
                ForEach(all.now) { a in
                    Tab(value: Navigator.Tab.agent(a.to)) {
                        NavigationStack { ThreadView(to: a.to).routes() }
                    } label: {
                        Label { Text(a.forText) } icon: { Image(systemName: a.needsYou ? "exclamationmark.circle.fill" : a.state == .working ? "circle.fill" : "circle") }
                    }
                    .badge(a.unread)
                    .tabPlacement(.sidebarOnly)
                }
            }
            }
        }
        .modifier(PadSidebar(pad: Self.pad))
        .modifier(AgentBar(hidden: width == .regular || hidesBar))
        .task(id: LiveKey(agent: lead?.agent.to, now: lead?.agent.now, plan: lead?.agent.plan.map(Picture.progress), others: lead?.others ?? 0,
                          mac: store.current?.id, on: liveOn, tick: Int((store.updated?.timeIntervalSince1970 ?? 0) / 120))) {
            // A demo (screenshots) starts none: the first one makes iOS ask about notifications.
            guard !store.demo else { return }
            await LiveRunning.sync(LiveRunning.state(all.now, board: store.board), mac: store.current?.title ?? "Mac")
        }
        .alert("That didn't go through", isPresented: Binding(get: { store.notice != nil }, set: { if !$0 { store.notice = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(store.notice ?? "")
        }
    }

    private static var pad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    // On a conversation or a question the composer and the answer buttons need the room, and so
    // does an Inbox with something to answer: its buttons would sit under the bar.
    private var hidesBar: Bool {
        switch nav.tab {
        case .inbox: !nav.inboxPath.isEmpty || store.needsCount > 0
        case .agents: !nav.agentsPath.isEmpty
        case .mac: false
        case .agent: true
        }
    }

    #if DEBUG
    // DIBS_DEMO_OPEN: a screen to start on, for screenshots (Demo.swift).
    private func openDemo() {
        guard let open = Demo.open else { return }
        let parts = open.split(separator: ":", maxSplits: 1).map(String.init)
        let arg = parts.count > 1 ? parts[1] : ""
        switch parts.first ?? "" {
        case "needs", "inbox": nav.tab = .inbox
        case "agents": nav.tab = .agents
        case "mac": nav.tab = .mac
        case "queue", "jobs": nav.tab = .mac; nav.macPath = [.queue]; nav.macPick = .queue
        case "history", "activity": nav.tab = .mac; nav.macPath = [.history]; nav.macPick = .history
        case "thread": nav.tab = .agents; nav.agentsPath = [.thread(arg)]; nav.agentPick = arg
        case "sidebar": nav.tab = .agent(arg)
        case "question": nav.inboxPath = [.question(arg)]; nav.inboxPick = "q-\(arg)"
        case "pick": nav.inboxPick = arg
        case "between": nav.tab = .agents; nav.agentsPath = [.between]
        case "run": nav.tab = .agents; nav.agentsPath = [.run(Int(arg) ?? 0)]
        case "helpers": nav.tab = .agents; nav.agentsPath = [.thread(arg), .helpers(arg)]
        case "folder", "reader", "table":
            nav.tab = .agents
            if let a = Demo.attachment(arg) {
                let route: Route = parts[0] == "folder" ? .folder(a, "") : parts[0] == "reader" ? .reader(a) : .table(a)
                nav.agentsPath = [route]
            }
        case "compose": nav.tab = .agents; nav.composing = true
        // A conversation opened and left, as a person would, for checking the tab bar comes back:
        // back:<to> goes back to the list, switch:<to> goes to the Inbox with it still open.
        case "back", "switch":
            nav.tab = .agents; nav.agentsPath = [.thread(arg)]
            Task {
                try? await Task.sleep(for: .seconds(3))
                if parts[0] == "back" { nav.agentsPath = [] } else { nav.tab = .inbox }
            }
        case "live": demoLive = true
        default: break
        }
    }
    #endif
}

// The iPad's tabs turn into a sidebar with who's working at its foot; a phone keeps the plain
// tab bar, which the sidebar style hid entirely on an iPhone in build 11.
private struct PadSidebar: ViewModifier {
    let pad: Bool

    func body(content: Content) -> some View {
        if pad {
            content.tabViewStyle(.sidebarAdaptable).tabViewSidebarBottomBar { SidebarWorking() }
        } else {
            content.tabViewStyle(.tabBarOnly)
        }
    }
}

// While agents work, a bar above the tabs names one and what it's doing (iOS 26.1's tab
// accessory, where Music keeps what's playing); a tap opens that agent.
private struct AgentBar: ViewModifier {
    @Environment(PhoneStore.self) private var store
    var hidden: Bool

    func body(content: Content) -> some View {
        if #available(iOS 26.1, *) {
            let lead = Picture.lead(store.agents.now)
            content.tabViewBottomAccessory(isEnabled: lead != nil && !hidden) {
                if let lead { AgentLine(agent: lead.agent, others: lead.others) }
            }
        } else {
            content
        }
    }
}

private struct AgentLine: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav
    let agent: Picture.Agent
    let others: Int

    var body: some View {
        Button {
            nav.tab = .agents
            nav.agentsPath = [.thread(agent.to)]
            nav.agentPick = agent.to
        } label: {
            HStack(spacing: 12) {
                Circle().fill(Palette.working).frame(width: 9, height: 9)
                    .phaseAnimator([1.0, 0.35]) { dot, o in dot.opacity(o) } animation: { _ in .easeInOut(duration: 1.1) }
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(agent.forText).font(Typeface.callout.weight(.semibold)).foregroundStyle(Palette.ink).lineLimit(1)
                    Text(detail).font(Typeface.footnote).foregroundStyle(Palette.ink2).lineLimit(1)
                }
                Spacer(minLength: 8)
                trailing.font(.callout.weight(.semibold).monospacedDigit()).foregroundStyle(Palette.ink)
            }
            .padding(.horizontal, 16)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        // The bar has the tab bar's fixed height: past this size its two lines don't fit.
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens its conversation")
    }

    // "Parsing hand histories · 2 more working".
    private var detail: String {
        [agent.now, others > 0 ? "\(others) more working" : nil].compactMap { $0 }.joined(separator: " · ")
    }

    // The plan's "3 of 5"; a job's countdown only when what it's doing now is that job.
    @ViewBuilder private var trailing: some View {
        if let id = agent.nowJob, let j = store.board?.jobs.first(where: { $0.id == id }), let e = j.endsAt.map({ Date(ms: $0) }), e > .now {
            Text(timerInterval: Date.now ... e, countsDown: true)
        } else if let p = agent.plan {
            Text(Picture.progress(p))
        }
    }
}

// The foot of the iPad's sidebar: who's working, on what. A tap opens that agent.
private struct SidebarWorking: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav

    var body: some View {
        let working = store.agents.now.filter { $0.state == .working && $0.now != nil }
        if !working.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(working.prefix(3)) { a in
                    Button { nav.tab = .agent(a.to) } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Circle().fill(Palette.working).frame(width: 7, height: 7).accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(a.forText).font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink).lineLimit(1)
                                Text(a.now ?? "").font(Typeface.footnote).foregroundStyle(Palette.ink2).lineLimit(1)
                            }
                            Spacer(minLength: 0)
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.vertical, 6)
        }
    }
}

extension View {
    func routes() -> some View {
        navigationDestination(for: Route.self) { r in
            switch r {
            case let .thread(to): ThreadView(to: to)
            case let .question(id): QuestionView(id: id)
            case let .picked(id, pick): QuestionView(id: id, pick: pick)
            case let .run(id): RunView(id: id)
            case .between: BetweenView()
            case .queue: JobsView()
            case .history: MacHistoryView()
            case let .helpers(to): HelpersView(to: to)
            case let .folder(a, path): FolderView(attachment: a, path: path)
            case let .reader(a): ReaderView(attachment: a)
            case let .table(a): TableView(attachment: a)
            }
        }
    }
}
