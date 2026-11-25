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

    enum Section: Hashable { case needs, agents }
    @State private var section: Section = .needs
    @State private var needsPath: [Route] = []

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
        .onChange(of: store.opening) { _, t in
            guard let t else { return }
            store.opening = nil
            section = .needs
            needsPath = if let q = t.question { [t.pick.map { .picked(q, $0) } ?? .question(q)] } else { t.thread.map { [.thread($0)] } ?? [] }
        }
    }

    private struct PollKey: Hashable {
        var active: Bool
        var mac: String?
    }

    private var tabs: some View {
        TabView(selection: $section) {
            Tab("Needs you", systemImage: "tray", value: .needs) {
                NavigationStack(path: $needsPath) { NeedsYouView().routes() }
            }
            .badge(store.needsCount)
            Tab("Agents", systemImage: "person.2", value: .agents) {
                NavigationStack { AgentsView().routes() }
            }
        }
        .alert("Not sent", isPresented: Binding(get: { store.notice != nil }, set: { if !$0 { store.notice = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(store.notice ?? "")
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
            }
        }
    }
}
