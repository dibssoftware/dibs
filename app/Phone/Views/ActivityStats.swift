import Charts
import SwiftUI

// The numbers per resource and per agent: the lead in sentences, today's busy hours, each
// resource, and each agent, which opens to its own numbers.
struct StatsPart: View {
    @Environment(PhoneStore.self) private var store
    let data: ActivityData
    @Binding var window: Activity.Window

    var body: some View {
        WindowPicker(window: $window)
        if let s = data.stats[window] {
            if s.totals.jobs == 0 && (s.totals.posts ?? 0) == 0 {
                ActivityQuiet(title: "Nothing ran through dibs in this window")
            } else {
                StatsLead(stats: s)
                TodayHours(stats: s)
                agents(s)
                resources(s)
                heldBack(s)
                if let m = Activity.machine(s.machine) {
                    ActivityHeader(title: "The Mac")
                    Text(m).font(Typeface.callout).foregroundStyle(Palette.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Palette.surface, in: .rect(cornerRadius: 16, style: .continuous))
                }
            }
        } else if data.failed.contains(.stats) {
            ActivityQuiet(title: "Couldn't read the numbers", detail: "Pull down to try again.")
        } else {
            ActivityLoading()
        }
    }

    @ViewBuilder
    private func agents(_ s: Stats) -> some View {
        let rows = s.agents.filter { $0.jobs > 0 || ($0.posts ?? 0) > 0 }
        if !rows.isEmpty {
            let most = rows.map { $0.runMs + $0.waitMs }.max() ?? 1
            KeyedHeader(header: ActivityHeader(title: "Agents"), key: UseWaitKey(use: "Running"))
            ActivityCard(items: rows) { a in
                NavigationLink(value: AgentStatsRoute(who: a.who, window: window)) {
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 5) {
                            AgentName(who: store.who(a.who), font: Typeface.callout.weight(.semibold), color: Palette.ink)
                            UseWaitBar(use: a.runMs, wait: a.waitMs, most: most)
                            Text(Activity.facts(a)).font(Typeface.footnote).foregroundStyle(Palette.ink2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Palette.ink3)
                            .accessibilityHidden(true)
                    }
                    .padding(.horizontal, 14).padding(.vertical, 11)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(store.who(a.who).spoken). \(Activity.facts(a))")
                .accessibilityHint("Opens its numbers")
                .accessibilityAddTraits(.isButton)
            }
        }
    }

    @ViewBuilder
    private func resources(_ s: Stats) -> some View {
        if !s.resources.isEmpty {
            ActivityHeader(title: "Resources")
            ActivityCard(items: s.resources) { r in
                VStack(alignment: .leading, spacing: 3) {
                    HeadLine {
                        Text(Plain.name(r.res)).font(Typeface.callout.weight(.semibold)).foregroundStyle(Palette.ink)
                    } trail: {
                        Text("busy \(Span.short(ms: r.busyMs))").font(Typeface.footnote).foregroundStyle(Palette.ink2)
                    }
                    Text(Activity.facts(r)).font(Typeface.footnote).foregroundStyle(Palette.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                    if let held = r.heldBy?.first {
                        Text("Held back most by \(held.label), \(Span.short(ms: held.ms))").font(Typeface.footnote).foregroundStyle(Palette.ink3)
                    }
                }
                .padding(.horizontal, 14).padding(.vertical, 11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
        }
    }

    @ViewBuilder
    private func heldBack(_ s: Stats) -> some View {
        if let held = s.totals.heldBy, !held.isEmpty {
            ActivityHeader(title: "What made jobs wait")
            Bars(items: held.prefix(6).map { Bars.Item(name: $0.label, value: $0.ms, note: Span.short(ms: $0.ms)) }, waiting: true)
        }
    }
}

// The lead: what the numbers say, in a few sentences.
struct StatsLead: View {
    let stats: Stats

    var body: some View {
        Text(stats.lead)
            .font(Typeface.callout).foregroundStyle(Palette.ink)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 10).padding(.horizontal, 4)
    }
}

// Today, hour by hour: minutes jobs ran (green) and waited (yellow). The hour in progress is
// lighter, since it isn't over.
struct TodayHours: View {
    let stats: Stats

    var body: some View {
        if let hours = Activity.today(stats, now: .now), hours.contains(where: { $0.runMin + $0.waitMin > 0 }) {
            KeyedHeader(header: ActivityHeader(title: "Today, by hour", note: "Job minutes each hour"), key: UseWaitKey(use: "Running"))
            chart(hours)
                .padding(14)
                .background(Palette.surface, in: .rect(cornerRadius: 16, style: .continuous))
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(spoken(hours))
        }
    }

    private func chart(_ hours: [Activity.Hour]) -> some View {
        let current = Calendar.current.component(.hour, from: .now)
        return Chart(hours) { h in
            let live = h.hour == current
            BarMark(x: .value("Hour", h.hour), y: .value("Minutes", h.runMin))
                .foregroundStyle(Palette.working.opacity(live ? 0.45 : 1))
            BarMark(x: .value("Hour", h.hour), y: .value("Minutes", h.waitMin))
                .foregroundStyle(Palette.yellow.opacity(live ? 0.45 : 1))
        }
        .chartXScale(domain: -0.5 ... 23.5)
        .chartXAxis {
            AxisMarks(values: [0, 6, 12, 18]) { v in
                AxisValueLabel { Text(Format.hourName(v.as(Int.self) ?? 0)).font(Typeface.footnote).foregroundStyle(Palette.ink3) }
            }
        }
        .chartYAxis {
            AxisMarks(position: .trailing, values: .automatic(desiredCount: 3)) { _ in
                AxisGridLine().foregroundStyle(Palette.hairline)
                AxisValueLabel().font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
        }
        .frame(height: 140)
    }

    // VoiceOver: the busiest hours, not 24 numbers.
    private func spoken(_ hours: [Activity.Hour]) -> String {
        let run = hours.map(\.runMin).reduce(0, +), wait = hours.map(\.waitMin).reduce(0, +)
        var out = "Today: jobs ran \(Span.short(ms: run * 60_000)) and waited \(Span.short(ms: wait * 60_000))."
        if let top = hours.max(by: { $0.runMin + $0.waitMin < $1.runMin + $1.waitMin }) {
            out += " Busiest from \(Format.hourName(top.hour)) to \(Format.hourName(top.hour + 1))."
        }
        return out
    }
}

// Named bars on a card: a label, its share of the biggest, and its value.
struct Bars: View {
    struct Item: Identifiable {
        var name: String
        var value: Double
        var note: String
        var id: String { name }
    }

    let items: [Item]
    // Yellow bars for time spent waiting, green for time spent running.
    var waiting = false

    var body: some View {
        let most = items.map(\.value).max() ?? 1
        ActivityCard(items: items) { i in
            VStack(alignment: .leading, spacing: 5) {
                HeadLine {
                    Text(i.name).font(Typeface.callout).foregroundStyle(Palette.ink).lineLimit(2)
                } trail: {
                    Text(i.note).font(Typeface.footnote.monospacedDigit()).foregroundStyle(Palette.ink2)
                }
                UseWaitBar(use: waiting ? 0 : i.value, wait: waiting ? i.value : 0, most: most)
            }
            .padding(.horizontal, 14).padding(.vertical, 10)
            .accessibilityElement(children: .combine)
        }
    }
}
