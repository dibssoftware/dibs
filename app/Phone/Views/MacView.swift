import SwiftUI

// The Mac tab, titled with the Mac's name: how it's doing, what's wrong and its fix, the hold
// on new jobs, the other machines, its settings, who can reach it, the Macs on this phone,
// and what only the Mac itself can do. Everything the page's Machines and Settings show.
struct MacView: View {
    @Environment(PhoneStore.self) private var store
    @State private var info = MacReads()
    @State private var visible = false

    // Screenshots of the lower sections (debug builds): DIBS_DEMO_MAC_AT names the one to start at.
    private static let order = ["health", "hold", "machines", "settings", "devices", "macs"]

    private func shows(_ section: String) -> Bool {
        #if DEBUG
        if let at = ProcessInfo.processInfo.environment["DIBS_DEMO_MAC_AT"], let from = Self.order.firstIndex(of: at),
           let i = Self.order.firstIndex(of: section) { return i >= from }
        #endif
        return true
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                StatusBanners(hold: false)
                if shows("health") {
                    MacHealth(board: info.board, maxLoad: info.machines?.maxLoad, pace: info.settings?.pace?.pace ?? info.machines?.pace)
                    MacAlerts(alerts: info.board?.alerts ?? store.board?.alerts ?? []) { await info.readBoard(store) }
                }
                if shows("hold") { MacHold() }
                if shows("machines") { MacGroup(machines: info.machines) }
                if shows("settings") { MacSettings(settings: info.settings, caps: info.board?.caps ?? []) { await info.readSettings(store) } }
                if shows("devices") { MacDevices(devices: info.devices) { await info.readDevices(store) } }
                if shows("macs") { MacSwitch() }
                MacOnly()
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Palette.canvas)
        .refreshable {
            await store.refreshNow()
            await info.readAll(store)
        }
        .navigationTitle(store.current?.title ?? "Mac")
        .toolbar { MacMenu() }
        .task(id: store.current?.id) { await info.readAll(store) }
        .onAppear { visible = true }
        .onDisappear { visible = false }
        // The board and the group change by the second; follow the store's poll while in view.
        .onChange(of: store.updated) {
            guard visible else { return }
            Task {
                await info.readBoard(store)
                await info.readMachines(store)
            }
        }
    }
}

// The four reads this tab makes past the store's own poll. Settings and devices change only
// when someone changes them, so they're read on opening, on pull, and after a change here.
@MainActor
@Observable
final class MacReads {
    var board: MacInfo.Board?
    var machines: MacInfo.Machines?
    var settings: MacInfo.Settings?
    var devices: [MacInfo.Device]?

    func readAll(_ store: PhoneStore) async {
        async let b: Void = readBoard(store)
        async let m: Void = readMachines(store)
        async let s: Void = readSettings(store)
        async let d: Void = readDevices(store)
        _ = await (b, m, s, d)
    }

    func readBoard(_ store: PhoneStore) async {
        if let b = await store.read(MacInfo.Board.self, "/api/board?posts=0") { board = b }
    }

    func readMachines(_ store: PhoneStore) async {
        if let m = await store.read(MacInfo.Machines.self, "/api/machines") { machines = m }
    }

    func readSettings(_ store: PhoneStore) async {
        if let s = await store.read(MacInfo.Settings.self, "/api/settings") { settings = s }
    }

    func readDevices(_ store: PhoneStore) async {
        if let d = await store.read([Lenient<MacInfo.Device>].self, "/api/paired") { devices = d.compactMap(\.value) }
    }
}

// A section's name over its card, as the Jobs tab heads its lists.
struct MacHeader: View {
    let title: String

    var body: some View {
        Text(title)
            .font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
            .padding(.top, 14).padding(.horizontal, 4)
            .accessibilityAddTraits(.isHeader)
    }
}

struct MacCard<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 12) { content }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.surface, in: .rect(cornerRadius: 18, style: .continuous))
    }
}

// A line of explanation under a control or a heading.
struct MacNote: View {
    let text: String
    var color: Color = Palette.ink2

    init(_ text: String, color: Color = Palette.ink2) {
        self.text = text
        self.color = color
    }

    var body: some View {
        Text(text).font(Typeface.footnote).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
    }
}

// A hairline between rows in one card.
struct MacRule: View {
    var body: some View { Rectangle().fill(Palette.hairline).frame(height: 1).accessibilityHidden(true) }
}
