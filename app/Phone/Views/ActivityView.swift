import SwiftUI

// What happened on the Mac, in three parts: what agents say they're doing (Progress), what
// went through dibs and who waited (History), and the numbers per resource and agent (Stats).
struct ActivityView: View {
    enum Part: String, CaseIterable, Identifiable {
        case progress = "Progress", history = "History", stats = "Stats"
        var id: String { rawValue }
    }

    @Environment(PhoneStore.self) private var store
    @State private var part: Part = .progress
    @State private var window: Activity.Window = .day
    @State private var data = ActivityData()
    // Only the demo sets it, to open an agent's numbers for a screenshot.
    @State private var demoAgent: AgentStatsRoute?

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                StatusBanners(hold: false)
                Picker("Show", selection: $part) {
                    ForEach(Part.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .padding(.bottom, 4)
                switch part {
                case .progress: ProgressPart(data: data)
                case .history: HistoryPart(data: data, window: $window)
                case .stats: StatsPart(data: data, window: $window)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Palette.canvas)
        .task(id: Load(part: part, window: window, mac: store.current?.id)) { await data.load(part, window, store) }
        .refreshable { await data.load(part, window, store) }
        .navigationTitle("Activity")
        .toolbar { MacMenu() }
        .navigationDestination(for: AgentStatsRoute.self) { r in AgentStatsView(route: r) }
        .navigationDestination(item: $demoAgent) { r in AgentStatsView(route: r) }
        #if DEBUG
        .task { openDemo() }
        #endif
    }

    #if DEBUG
    // DIBS_DEMO_OPEN=activity:history, activity:stats or activity:agent:<name>, for screenshots.
    private func openDemo() {
        let parts = (Demo.open ?? "").split(separator: ":", maxSplits: 2).map(String.init)
        guard parts.first == "activity", parts.count > 1 else { return }
        part = Part.allCases.first { $0.rawValue.lowercased() == parts[1] } ?? (parts[1] == "agent" ? .stats : part)
        if parts[1] == "agent", parts.count > 2 { demoAgent = AgentStatsRoute(who: parts[2], window: window) }
    }
    #endif
}

private struct Load: Hashable {
    var part: ActivityView.Part
    var window: Activity.Window
    var mac: String?
}

// What the three parts read, kept while the tab is open so switching back shows the last
// answer at once while a fresh one loads. A Mac switch starts over.
@MainActor @Observable
final class ActivityData {
    var posts: [ProgressPost]?
    var past: [Activity.Window: Activity.Past] = [:]
    var stats: [Activity.Window: Stats] = [:]
    var failed: Set<ActivityView.Part> = []
    private var mac: String?

    func load(_ part: ActivityView.Part, _ window: Activity.Window, _ store: PhoneStore) async {
        if mac != store.current?.id {
            mac = store.current?.id
            (posts, past, stats, failed) = (nil, [:], [:], [])
        }
        let ok: Bool
        switch part {
        case .progress:
            let read = await store.read([ProgressPost].self, "/api/posts")
            if let read { posts = read }
            ok = read != nil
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
        Picker("Covering", selection: $window) {
            ForEach(Activity.Window.allCases) { Text($0.title).tag($0) }
        }
        .pickerStyle(.segmented)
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
        .background(Palette.surface, in: .rect(cornerRadius: 16, style: .continuous))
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
