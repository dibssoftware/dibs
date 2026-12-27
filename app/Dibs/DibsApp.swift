import SwiftUI

@main
struct DibsApp: App {
    @State private var store: Store

    init() {
        Typeface.register()
        let store = Store()
        store.start()
        // The Dock shows the colorway picked in Settings, once the app is up.
        DispatchQueue.main.async { IconChoice.current.apply() }
        _store = State(initialValue: store)
    }

    var body: some Scene {
        Window("dibs", id: "main") {
            RootView()
                .environment(store)
                .font(Typeface.body)
        }
        .defaultSize(width: 980, height: 700)
        // The page has no title bar: the frame runs to the window's top edge,
        // with the traffic lights on the rail.
        .windowStyle(.hiddenTitleBar)
        .windowResizability(.contentMinSize)
        .commands { GoCommands(store: store) }

        Window("dibs app", id: "settings") {
            AppSettings()
                .environment(store)
                .font(Typeface.body)
        }
        .windowResizability(.contentSize)
        .defaultLaunchBehavior(.suppressed)

        MenuBarExtra {
            MenuBarView()
                .environment(store)
                .font(Typeface.body)
        } label: {
            MenuBarLabel()
                .environment(store)
        }
        .menuBarExtraStyle(.window)
    }
}

struct GoCommands: Commands {
    let store: Store
    @Environment(\.openWindow) private var openWindow

    var body: some Commands {
        CommandGroup(after: .appInfo) {
            Button("Check for Updates\u{2026}") {
                openWindow(id: "settings")
                Task { await store.checkForUpdate(byHand: true) }
            }
        }
        CommandGroup(replacing: .appSettings) {
            Button("Settings\u{2026}") { openWindow(id: "settings") }
                .keyboardShortcut(",")
        }
        CommandMenu("Go") {
            // The page's menu, in its order.
            ForEach(Array(Store.Section.allCases.enumerated()), id: \.element) { i, section in
                Button(section.title) { show(section) }.keyboardShortcut(KeyEquivalent(Character("\(i + 1)")))
            }
            Divider()
            Button("Reload") { store.page.load() }.keyboardShortcut("r")
        }
    }

    private func show(_ section: Store.Section) {
        openWindow(id: "main")
        store.page.go(section)
    }
}
