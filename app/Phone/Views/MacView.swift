import SwiftUI

// The Mac tab (3.6): the Mac's name first, then how it's doing (Status), the queue of jobs and the
// history one tap down, the hold on new jobs, its settings, the other machines, who can reach it,
// and the Macs on this phone. Anything only the Mac can do offers its command to copy.
struct MacView: View {
    @Environment(PhoneStore.self) private var store
    let info: MacReads
    @State private var visible = false

    // Screenshots of the lower sections (debug builds): DIBS_DEMO_MAC_AT names the one to start at.
    private static let order: [MacSection] = [.status, .hold, .settings, .machines, .devices, .macs]

    private func shows(_ section: MacSection) -> Bool {
        #if DEBUG
        if let at = ProcessInfo.processInfo.environment["DIBS_DEMO_MAC_AT"].flatMap(MacSection.init(rawValue:)),
           let from = Self.order.firstIndex(of: at), let i = Self.order.firstIndex(of: section) { return i >= from }
        #endif
        return true
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                if let name = store.board?.name ?? store.current?.title {
                    Text(name).font(Typeface.footnote).foregroundStyle(Palette.ink3).padding(.horizontal, 4)
                }
                StatusBanners()
                if shows(.status) {
                    MacParts(section: .status, info: info)
                    MacLinks()
                }
                ForEach(Self.order.dropFirst().filter(shows), id: \.self) { s in MacParts(section: s, info: info) }
                MacOnly()
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .barRoom()
        .backdrop()
        .refreshable {
            await store.refreshNow()
            await info.readAll(store)
        }
        .navigationTitle("Mac")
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

// Queue and History: one row each, one tap down.
private struct MacLinks: View {
    @Environment(PhoneStore.self) private var store

    var body: some View {
        VStack(spacing: 0) {
            NavigationLink(value: Route.queue) { link("Queue", queueLine) }
            MacRule().padding(.leading, 16)
            NavigationLink(value: Route.history) { link("History", "Day, week, month") }
        }
        .buttonStyle(.plain)
        .card()
        .padding(.top, 4)
    }

    // "2 running, 17 waiting".
    private var queueLine: String {
        let running = Jobs.running(store.board).count, waiting = Jobs.waiting(store.board).count
        if running + waiting == 0 { return "Nothing running" }
        return waiting == 0 ? "\(running) running" : "\(running) running, \(waiting) waiting"
    }

    private func link(_ title: String, _ detail: String) -> some View {
        HStack {
            Text(title).font(Typeface.body).foregroundStyle(Palette.ink)
            Spacer()
            Text(detail).font(Typeface.callout).foregroundStyle(Palette.ink2)
            Image(systemName: "chevron.right").font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink3)
        }
        .padding(.horizontal, 16).padding(.vertical, 13)
        .contentShape(.rect)
    }
}

// One section's cards, the same on a phone's one scroll and in an iPad's detail column.
struct MacParts: View {
    @Environment(PhoneStore.self) private var store
    let section: MacSection
    let info: MacReads

    var body: some View {
        switch section {
        case .status:
            MacHealth(board: info.board, maxLoad: info.machines?.maxLoad, pace: info.settings?.pace?.pace ?? info.machines?.pace)
            MacAlerts(alerts: info.board?.alerts ?? store.board?.alerts ?? []) { await info.readBoard(store) }
        case .hold: MacHold()
        case .settings: MacSettings(settings: info.settings, caps: info.board?.caps ?? []) { await info.readSettings(store) }
        case .machines: MacGroup(machines: info.machines)
        case .devices: MacDevices(devices: info.devices) { await info.readDevices(store) }
        case .macs:
            MacSwitch()
            PhoneSettings()
        case .queue, .history: EmptyView()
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
            .card()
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
