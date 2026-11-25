import SwiftUI

// An agent's own numbers, opened from Stats: what it ran and waited, how its runs ended,
// where its time went, its top commands and what held it back.
struct AgentStatsRoute: Hashable {
    var who: String
    var window: Activity.Window
}

struct AgentStatsView: View {
    @Environment(PhoneStore.self) private var store
    let route: AgentStatsRoute
    @State private var stats: Stats?
    @State private var failed = false

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                Text(subtitle).font(Typeface.footnote).foregroundStyle(Palette.ink3)
                    .padding(.horizontal, 4)
                if let s = stats {
                    content(s)
                } else if failed {
                    ActivityQuiet(title: "Couldn't read its numbers", detail: "Pull down to try again.")
                } else {
                    ActivityLoading()
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Palette.canvas)
        .navigationTitle(store.who(route.who).name)
        .task { await load() }
        .refreshable { await load() }
    }

    // "Subagent of web-app, past 24 hours": the title holds only the name.
    private var subtitle: String {
        let past = "past \(route.window.title)"
        guard let parent = store.who(route.who).parent else { return past.prefix(1).uppercased() + past.dropFirst() }
        return "Subagent of \(parent), \(past)"
    }

    private func load() async {
        let name = route.who.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? route.who
        let read = await store.read(Stats.self, "/api/stats?since=\(route.window.rawValue)&agent=\(name)")
        if let read { stats = read }
        failed = read == nil
    }

    @ViewBuilder
    private func content(_ s: Stats) -> some View {
        if let a = s.agents.first(where: { $0.who == route.who }) ?? s.agents.first {
            StatsLead(stats: s)
            let facts = Activity.detail(a)
            if !facts.isEmpty {
                Text(facts.joined(separator: " ")).font(Typeface.callout).foregroundStyle(Palette.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 4)
            }
            TodayHours(stats: s)
            endings(a)
            if let res = a.resources, !res.isEmpty {
                ActivityHeader(title: "Where its time went")
                Bars(items: res.map { Bars.Item(name: Plain.name($0.name), value: $0.ms, note: "\(Span.short(ms: $0.ms)), \(Stats.plural($0.n, "job"))") })
            }
            if let cmds = a.commands, !cmds.isEmpty {
                ActivityHeader(title: "Top commands")
                commands(cmds)
            }
            if let held = a.heldBy, !held.isEmpty {
                ActivityHeader(title: "What made it wait")
                Bars(items: held.prefix(6).map { Bars.Item(name: $0.label, value: $0.ms, note: Span.short(ms: $0.ms)) }, waiting: true)
            }
        } else {
            ActivityQuiet(title: "It ran nothing through dibs in this window")
        }
    }

    // How its runs ended: one bar split by exit code, then each code with its count.
    @ViewBuilder
    private func endings(_ a: Stats.AgentStats) -> some View {
        let list = Activity.endings(a)
        if !list.isEmpty {
            let total = list.map(\.count).reduce(0, +)
            ActivityHeader(title: "How its runs ended")
            VStack(alignment: .leading, spacing: 10) {
                Canvas { context, size in
                    var x: CGFloat = 0
                    for e in list {
                        let w = size.width * CGFloat(e.count) / CGFloat(max(total, 1))
                        context.fill(Path(CGRect(x: x, y: 0, width: max(0, w - 2), height: size.height)), with: .color(color(e.kind)))
                        x += w
                    }
                }
                .frame(height: 8)
                .clipShape(.capsule)
                .accessibilityHidden(true)
                ForEach(list) { e in
                    HStack(spacing: 8) {
                        RoundedRectangle(cornerRadius: 2).fill(color(e.kind)).frame(width: 8, height: 8).accessibilityHidden(true)
                        Text(e.label).font(Typeface.callout).foregroundStyle(Palette.ink)
                        Spacer()
                        Text("\(e.count) (\(Int((100 * Double(e.count) / Double(max(total, 1))).rounded()))%)")
                            .font(Typeface.footnote.monospacedDigit()).foregroundStyle(Palette.ink2)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(14)
            .background(Palette.surface, in: .rect(cornerRadius: 16, style: .continuous))
        }
    }

    private struct Command: Identifiable {
        var c: Stats.Named
        var id: String { c.name }
    }

    private func commands(_ cmds: [Stats.Named]) -> some View {
        ActivityCard(items: cmds.prefix(8).map(Command.init)) { item in
            VStack(alignment: .leading, spacing: 3) {
                Text(item.c.name).font(.system(.footnote, design: .monospaced)).foregroundStyle(Palette.ink)
                    .lineLimit(3)
                Text("\(item.c.n) run\(item.c.n == 1 ? "" : "s"), \(Span.short(ms: item.c.ms)) in all").font(Typeface.footnote).foregroundStyle(Palette.ink2)
            }
            .padding(.horizontal, 14).padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        }
    }

    private func color(_ k: Activity.Ending.Kind) -> Color {
        switch k {
        case .worked: Palette.working
        case .stopped: Palette.ink3
        case .failed: Palette.accent
        }
    }
}
