import SwiftUI

// Mac > History (3.6): what went through dibs in the window, then the numbers per resource and
// agent, stacked under one window picker. The Activity tab's History and Stats, moved here.
struct MacHistoryView: View {
    enum Part: String { case history, stats }

    @Environment(PhoneStore.self) private var store
    @State private var window: Activity.Window = .day
    @State private var data = ActivityData()

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                StatusBanners()
                HistoryPart(data: data, window: $window)
                StatsPart(data: data, window: $window, picker: false)
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
            .frame(maxWidth: 760)
            .frame(maxWidth: .infinity)
        }
        .barRoom()
        .backdrop()
        .task(id: Load(window: window, mac: store.current?.id)) {
            async let h: Void = data.load(.history, window, store)
            async let s: Void = data.load(.stats, window, store)
            _ = await (h, s)
        }
        .refreshable {
            await data.load(.history, window, store)
            await data.load(.stats, window, store)
        }
        .navigationTitle("History")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(for: AgentStatsRoute.self) { r in AgentStatsView(route: r) }
    }
}

private struct Load: Hashable {
    var window: Activity.Window
    var mac: String?
}

// What the three parts read, kept while the tab is open so switching back shows the last
// answer at once while a fresh one loads. A Mac switch starts over.
@MainActor @Observable
final class ActivityData {
    var past: [Activity.Window: Activity.Past] = [:]
    var stats: [Activity.Window: Stats] = [:]
    var failed: Set<MacHistoryView.Part> = []
    private var mac: String?

    func load(_ part: MacHistoryView.Part, _ window: Activity.Window, _ store: PhoneStore) async {
        if mac != store.current?.id {
            mac = store.current?.id
            (past, stats, failed) = ([:], [:], [])
        }
        let ok: Bool
        switch part {
        case .history:
            let read = await store.read(Activity.Past.self, "/api/history?since=\(window.rawValue)")
            if let read { past[window] = read }
            ok = read != nil
        case .stats:
            let read = await store.read(Stats.self, "/api/stats?since=\(window.rawValue)")
            if let read { stats[window] = read }
            ok = read != nil
        }
        if ok { failed.remove(part) } else { failed.insert(part) }
    }
}

// A card's heading, as the other tabs set theirs.
struct ActivityHeader: View {
    let title: String
    var note: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
                .accessibilityAddTraits(.isHeader)
            if let note { Text(note).font(Typeface.footnote).foregroundStyle(Palette.ink3) }
        }
        .padding(.top, 12).padding(.horizontal, 4)
    }
}

// A heading with the bars' key beside it, or under it when the text is too big for both.
struct KeyedHeader: View {
    let header: ActivityHeader
    let key: UseWaitKey

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .lastTextBaseline) {
                header
                Spacer()
                key.padding(.trailing, 4)
            }
            VStack(alignment: .leading, spacing: 4) {
                header
                key.padding(.horizontal, 4)
            }
        }
    }
}

// The window History and Stats cover: the past day, week or month.
struct WindowPicker: View {
    @Binding var window: Activity.Window

    var body: some View {
        PillPicker(selection: $window, options: Activity.Window.allCases.map { ($0, $0.title) })
        .controlSize(.small)
    }
}

// Rows on one surface card, split by hairlines.
struct ActivityCard<Item: Identifiable, Row: View>: View {
    let items: [Item]
    @ViewBuilder var row: (Item) -> Row

    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { i, item in
                if i > 0 { Rectangle().fill(Palette.hairline).frame(height: 1).padding(.leading, 14) }
                row(item)
            }
        }
        .card()
    }
}

// While a read is on its way, or when it came back empty or not at all.
struct ActivityQuiet: View {
    let title: String
    var detail: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(Typeface.title).foregroundStyle(Palette.ink)
            if let detail {
                Text(detail).font(Typeface.callout).foregroundStyle(Palette.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.top, 12).padding(.horizontal, 4)
        .accessibilityElement(children: .combine)
    }
}

struct ActivityLoading: View {
    var body: some View {
        ProgressView().frame(maxWidth: .infinity).padding(.top, 60)
    }
}

// Time used and time waited, as one bar: green for using, yellow for waiting, scaled to the
// busiest row so rows compare at a glance.
struct UseWaitBar: View {
    let use: Double
    let wait: Double
    let most: Double

    var body: some View {
        Canvas { context, size in
            let scale = size.width / max(most, 1)
            var x: CGFloat = 0
            for (ms, color) in [(use, Palette.working), (wait, Palette.yellow)] where ms > 0 {
                let w = max(3, ms * scale)
                context.fill(Path(roundedRect: CGRect(x: x, y: 0, width: w, height: size.height), cornerRadius: size.height / 2), with: .color(color))
                x += w + 2
            }
        }
        .frame(height: 6)
        .accessibilityHidden(true)
    }
}

// The key for the green and yellow bars.
struct UseWaitKey: View {
    var use = "Using"
    var wait = "Waiting"

    var body: some View {
        HStack(spacing: 12) {
            key(use, Palette.working)
            key(wait, Palette.yellow)
        }
        .font(Typeface.footnote).foregroundStyle(Palette.ink2)
        .accessibilityHidden(true)
    }

    private func key(_ label: String, _ color: Color) -> some View {
        HStack(spacing: 5) {
            RoundedRectangle(cornerRadius: 2).fill(color).frame(width: 8, height: 8)
            Text(label)
        }
    }
}
