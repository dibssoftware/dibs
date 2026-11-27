import SwiftUI

// Each tab is a stack on a phone and a split view on an iPad (5.2): the list in one column, what's
// picked in the next. In a narrow window (Slide Over, a thin split) the iPad gets the phone's.

struct InboxTab: View {
    @Environment(Navigator.self) private var nav
    @Environment(\.horizontalSizeClass) private var width

    var body: some View {
        @Bindable var nav = nav
        if width == .regular {
            NavigationSplitView {
                InboxView(split: true).navigationSplitViewColumnWidth(min: 340, ideal: 400, max: 480)
            } detail: {
                NavigationStack { InboxDetail().routes() }
                    .id(nav.inboxPick)
            }
        } else {
            NavigationStack(path: $nav.inboxPath) { InboxView().routes() }
        }
    }
}

// The picked Inbox row in full: a question's conversation with its ticket at the foot, an alert
// with its fix, a handoff. Nothing picked: the count, large and quiet.
private struct InboxDetail: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav

    var body: some View {
        let rows = store.needs.rows
        switch rows.first(where: { $0.id == nav.inboxPick }) {
        case .question(let q)?: ThreadView(to: q.agent ?? q.who)
        case .ask(let a)?: ThreadView(to: a.to)
        case .pending(let p)?: ThreadView(to: p.who)
        case .alert(let a)?:
            ScrollView { UrgentAlertCard(alert: a).padding(20).frame(maxWidth: 600) }.backdrop()
        case .handoff(let h)?:
            ScrollView { HandoffCard(h: h).padding(20).frame(maxWidth: 600) }.backdrop()
        case nil: EmptyCount(count: rows.count)
        }
    }
}

struct EmptyCount: View {
    let count: Int

    var body: some View {
        Text(count == 0 ? "Nothing needs you" : "\(count) need\(count == 1 ? "s" : "") you")
            .font(Typeface.largeTitle).tracking(-1)
            .foregroundStyle(Palette.ink3)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .backdrop()
    }
}

struct AgentsTab: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav
    @Environment(\.horizontalSizeClass) private var width
    @State private var columns: NavigationSplitViewVisibility = .automatic
    @State private var total: Double = 0

    var body: some View {
        @Bindable var nav = nav
        if width == .regular {
            NavigationSplitView(columnVisibility: $columns) {
                AgentsView(split: true).navigationSplitViewColumnWidth(min: 320, ideal: 380, max: 460)
            } detail: {
                NavigationStack(path: $nav.agentsPath) {
                    Group {
                        if let pick = nav.agentPick { ThreadView(to: pick).id(pick) } else { EmptyCount(count: store.needsCount) }
                    }
                    .routes()
                }
                .environment(\.wide, Layout.showsInspector(width: total))
            }
            .onGeometryChange(for: Double.self) { $0.size.width } action: { total = $0 }
            .onChange(of: nav.agentPick) { nav.agentsPath = [] }
        } else {
            NavigationStack(path: $nav.agentsPath) { AgentsView().routes() }
        }
    }
}

// The Mac's sections, as the iPad's middle column lists them.
enum MacSection: String, CaseIterable, Identifiable, Hashable {
    case status, queue, hold, history, settings, machines, devices, macs
    var id: String { rawValue }
    var title: String {
        switch self {
        case .status: "Status"
        case .queue: "Queue"
        case .hold: "Hold"
        case .history: "History"
        case .settings: "Settings"
        case .machines: "Other machines"
        case .devices: "Signed in"
        case .macs: "Macs on this phone"
        }
    }

    var icon: String {
        switch self {
        case .status: "gauge.with.dots.needle.33percent"
        case .queue: "list.number"
        case .hold: "pause.circle"
        case .history: "clock"
        case .settings: "slider.horizontal.3"
        case .machines: "server.rack"
        case .devices: "iphone"
        case .macs: "desktopcomputer"
        }
    }
}

struct MacTab: View {
    @Environment(PhoneStore.self) private var store
    @Environment(Navigator.self) private var nav
    @Environment(\.horizontalSizeClass) private var width
    @State private var info = MacReads()

    var body: some View {
        @Bindable var nav = nav
        if width == .regular {
            NavigationSplitView {
                List(MacSection.allCases, selection: $nav.macPick) { s in
                    Label(s.title, systemImage: s.icon).font(Typeface.body).tag(s)
                }
                .navigationTitle("Mac")
                .navigationSplitViewColumnWidth(min: 260, ideal: 300, max: 360)
                .safeAreaInset(edge: .top) {
                    if let name = store.board?.name {
                        Text(name).font(Typeface.footnote).foregroundStyle(Palette.ink3)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20)
                    }
                }
            } detail: {
                NavigationStack {
                    MacSectionView(section: nav.macPick ?? .status, info: info).routes()
                }
            }
            .task(id: store.current?.id) { await info.readAll(store) }
        } else {
            NavigationStack(path: $nav.macPath) { MacView(info: info).routes() }
        }
    }
}

// One Mac section on its own, for the iPad's detail column.
struct MacSectionView: View {
    @Environment(PhoneStore.self) private var store
    let section: MacSection
    let info: MacReads

    var body: some View {
        Group {
            switch section {
            case .queue: JobsView()
            case .history: MacHistoryView()
            default:
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        MacParts(section: section, info: info)
                    }
                    .padding(20)
                    .frame(maxWidth: 680, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
                .backdrop()
                .navigationTitle(section.title)
                .navigationBarTitleDisplayMode(.inline)
            }
        }
        .refreshable { await info.readAll(store) }
    }
}
