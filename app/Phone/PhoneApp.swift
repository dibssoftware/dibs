import SwiftUI

@main
struct PhoneApp: App {
    @UIApplicationDelegateAdaptor(PhoneDelegate.self) private var delegate
    @State private var store: PhoneStore

    init() {
        Typeface.register()
        _store = State(initialValue: PhoneStore())
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .font(Typeface.body)
                .tint(Palette.accent)
                #if DEBUG
                // Screenshots in dark mode: this simulator's outer screen ignores the system setting.
                .preferredColorScheme(Demo.dark ? .dark : nil)
                #endif
                .onAppear { delegate.store = store }
        }
    }
}

enum Route: Hashable {
    case thread(String)
    case question(String)
    // A question opened from a notification's button: that choice picked, waiting for Face ID.
    case picked(String, String)
}

struct RootView: View {
    @Environment(PhoneStore.self) private var store
    @Environment(\.scenePhase) private var phase

    enum Section: Hashable { case needs, agents, jobs, activity, mac }
    @State private var section: Section = .needs
    @State private var needsPath: [Route] = []
    @State private var agentsPath: [Route] = []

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
        #endif
        .onChange(of: store.opening) { _, t in
            guard let t else { return }
            store.opening = nil
            section = .needs
            needsPath = if let q = t.question { [t.pick.map { .picked(q, $0) } ?? .question(q)] } else { t.thread.map { [.thread($0)] } ?? [] }
        }
    }

    @AppStorage(LiveRunning.setting) private var liveOn = true

    private struct LiveKey: Hashable {
        var jobs: [PageBoard.Job]
        var waiting: Int
        var mac: String?
        var on: Bool
        var tick: Int
    }

    private struct PollKey: Hashable {
        var active: Bool
        var mac: String?
    }

    private var tabs: some View {
        TabView(selection: $section) {
            // One word each (the owner's rule, 2026-11-25), and the Mac's tab says Mac whatever the
            // Mac is called: a name like "Jordan's Mac mini" crowded the bar.
            Tab("Inbox", systemImage: "tray", value: .needs) {
                NavigationStack(path: $needsPath) { NeedsYouView().routes() }
            }
            .badge(store.needsCount)
            Tab("Agents", systemImage: "person.2", value: .agents) {
                NavigationStack(path: $agentsPath) { AgentsView().routes() }
            }
            Tab("Jobs", systemImage: "ticket", value: .jobs) {
                NavigationStack { JobsView().routes() }
            }
            Tab("Activity", systemImage: "chart.bar.xaxis", value: .activity) {
                NavigationStack { ActivityView().routes() }
            }
            Tab("Mac", systemImage: "desktopcomputer", value: .mac) {
                NavigationStack { MacView().routes() }
            }
            .badge(store.board?.alertCount ?? 0)
        }
        .modifier(RunningBar())
        .task(id: LiveKey(jobs: Jobs.running(store.board), waiting: Jobs.waiting(store.board).count, mac: store.current?.id,
                          on: liveOn, tick: Int((store.updated?.timeIntervalSince1970 ?? 0) / 120))) {
            let state = LiveRunning.state(store.board) { store.known($0) }
            await LiveRunning.sync(state, mac: store.current?.title ?? "Mac")
        }
        .environment(\.openTab) { section = $0 }
        .alert("That didn't go through", isPresented: Binding(get: { store.notice != nil }, set: { if !$0 { store.notice = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(store.notice ?? "")
        }
    }

    #if DEBUG
    // DIBS_DEMO_OPEN: a screen to start on, for screenshots (Demo.swift).
    private func openDemo() {
        guard let open = Demo.open else { return }
        let parts = open.split(separator: ":", maxSplits: 1).map(String.init)
        switch parts.first ?? "" {
        case "agents": section = .agents
        case "jobs": section = .jobs
        case "activity": section = .activity
        case "mac": section = .mac
        case "thread": section = .agents; agentsPath = [.thread(parts[1])]
        case "question": needsPath = [.question(parts[1])]
        default: break
        }
    }
    #endif
}

extension EnvironmentValues {
    // Switches tabs from inside one: the Inbox's glance opens Agents, Jobs or the Mac.
    @Entry var openTab: (RootView.Section) -> Void = { _ in }
}

// While jobs run, a bar above the tabs says what's running and when it ends (iOS 26.1's tab
// accessory, where Music keeps what's playing); a tap opens Jobs.
private struct RunningBar: ViewModifier {
    @Environment(PhoneStore.self) private var store
    @Environment(\.openTab) private var openTab

    func body(content: Content) -> some View {
        if #available(iOS 26.1, *) {
            let running = Jobs.running(store.board)
            content.tabViewBottomAccessory(isEnabled: !running.isEmpty) {
                RunningLine(jobs: running)
            }
        } else {
            content
        }
    }
}

private struct RunningLine: View {
    @Environment(\.openTab) private var openTab
    let jobs: [PageBoard.Job]

    var body: some View {
        Button { openTab(.jobs) } label: {
            HStack(spacing: 10) {
                Image(systemName: "gearshape.2.fill").foregroundStyle(Palette.working)
                    .symbolEffect(.rotate, options: .repeating)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 0) {
                    Text(jobs.first?.title ?? "").font(Typeface.callout.weight(.semibold)).lineLimit(1)
                    Text(detail).font(Typeface.footnote).foregroundStyle(Palette.ink2).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens Jobs")
    }

    // "about 4 min left", and how many others run beside it.
    private var detail: String {
        var parts: [String] = []
        if let ends = jobs.first?.ends { parts.append("\(ends) left") }
        if jobs.count > 1 { parts.append("\(jobs.count - 1) more running") }
        return parts.isEmpty ? "Running" : parts.joined(separator: " · ")
    }
}

extension View {
    func routes() -> some View {
        navigationDestination(for: Route.self) { r in
            switch r {
            case let .thread(to): ThreadView(to: to)
            case let .question(id): QuestionView(id: id)
            case let .picked(id, pick): QuestionView(id: id, pick: pick)
            }
        }
    }
}
