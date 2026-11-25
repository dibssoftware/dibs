import SwiftUI

// What went through dibs in the window: the verdict first, then where the time went by
// resource and by agent, what someone changed by hand, and every event as a sentence.
struct HistoryPart: View {
    @Environment(PhoneStore.self) private var store
    let data: ActivityData
    @Binding var window: Activity.Window
    // The timeline is long on a busy week; it grows a page at a time.
    @State private var shown = 60
    @State private var allChanges = false

    private static let page = 60
    private static let changesFirst = 4

    var body: some View {
        WindowPicker(window: $window)
        if let h = data.past[window] {
            verdict(h)
            resources(h)
            agents(h)
            changes(h)
            timeline(h)
        } else if data.failed.contains(.history) {
            ActivityQuiet(title: "Couldn't read the history", detail: "Pull down to try again.")
        } else {
            ActivityLoading()
        }
    }

    @ViewBuilder
    private func verdict(_ h: Activity.Past) -> some View {
        if let first = h.lines.first {
            VStack(alignment: .leading, spacing: 6) {
                Text(first).font(Typeface.title).foregroundStyle(Palette.ink)
                ForEach(h.lines.dropFirst(), id: \.self) { l in
                    Text(l).font(Typeface.callout).foregroundStyle(Palette.ink2)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 10).padding(.horizontal, 4)
            .accessibilityElement(children: .combine)
        }
    }

    private struct ResourceItem: Identifiable {
        var name: String
        var stats: History.Resource
        var id: String { name }
    }

    @ViewBuilder
    private func resources(_ h: Activity.Past) -> some View {
        let rows = Activity.resources(h).map { ResourceItem(name: $0.name, stats: $0.stats) }
        if !rows.isEmpty {
            ActivityHeader(title: "By resource")
            ActivityCard(items: rows) { r in
                VStack(alignment: .leading, spacing: 3) {
                    HeadLine {
                        Text(r.name).font(Typeface.callout.weight(.semibold)).foregroundStyle(Palette.ink)
                    } trail: {
                        Text("in use \(Span.short(ms: r.stats.busyMs))").font(Typeface.footnote).foregroundStyle(Palette.ink2)
                    }
                    Text(Activity.waitFacts(r.stats)).font(Typeface.footnote)
                        .foregroundStyle(r.stats.waitMs > 0 ? Palette.ink2 : Palette.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 14).padding(.vertical, 11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
        }
    }

    private struct AgentItem: Identifiable {
        var who: String
        var stats: History.Agent
        var id: String { who }
    }

    @ViewBuilder
    private func agents(_ h: Activity.Past) -> some View {
        let rows = Activity.agents(h).prefix(20).map { AgentItem(who: $0.who, stats: $0.stats) }
        if !rows.isEmpty {
            let most = rows.map { $0.stats.holdMs + $0.stats.waitMs }.max() ?? 1
            KeyedHeader(header: ActivityHeader(title: "By agent"), key: UseWaitKey())
            ActivityCard(items: Array(rows)) { a in
                VStack(alignment: .leading, spacing: 6) {
                    HeadLine {
                        AgentName(who: store.who(a.who))
                    } trail: {
                        Text("\(Span.short(ms: a.stats.holdMs)) using, \(Span.short(ms: a.stats.waitMs)) waiting")
                            .font(Typeface.footnote.monospacedDigit()).foregroundStyle(Palette.ink2)
                    }
                    UseWaitBar(use: a.stats.holdMs, wait: a.stats.waitMs, most: most)
                }
                .padding(.horizontal, 14).padding(.vertical, 11)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(store.who(a.who).spoken): \(Span.short(ms: a.stats.holdMs)) using, \(Span.short(ms: a.stats.waitMs)) waiting, \(Stats.plural(a.stats.runs, "turn"))")
            }
        }
    }

    @ViewBuilder
    private func changes(_ h: Activity.Past) -> some View {
        if !h.changes.isEmpty {
            let list = allChanges ? h.changes : Array(h.changes.prefix(Self.changesFirst))
            ActivityHeader(title: "Changed by hand")
            ActivityCard(items: list) { e in
                EventRow(title: Activity.change(e) { store.who($0).name }, text: nil, who: nil, at: e.date, icon: "hand.raised", tint: Palette.ink2)
            }
            if h.changes.count > Self.changesFirst && !allChanges {
                Button("Show all \(h.changes.count)") { allChanges = true }
                    .font(Typeface.footnote.weight(.semibold)).padding(.horizontal, 4)
            }
        }
    }

    @ViewBuilder
    private func timeline(_ h: Activity.Past) -> some View {
        let events = h.events.filter { Activity.shownKinds.contains($0.kind) }
        if events.isEmpty {
            ActivityHeader(title: "What happened")
            Text("Nothing went through dibs in this window.").font(Typeface.callout).foregroundStyle(Palette.ink2).padding(.horizontal, 4)
        } else {
            let now = Date.now
            ForEach(Activity.days(Array(events.prefix(shown)), now: now)) { day in
                ActivityHeader(title: day.title)
                ActivityCard(items: day.events) { e in
                    if let line = Activity.line(e) {
                        EventRow(title: Activity.title(e), text: line.text, who: e.who, at: e.date, icon: icon(line.tone, e), tint: tint(line.tone),
                                 res: e.purpose == nil ? nil : Jobs.resources(e.res))
                    }
                }
            }
            if events.count > shown {
                Button("Show earlier events") { shown += Self.page }
                    .font(Typeface.footnote.weight(.semibold)).padding(.horizontal, 4).padding(.top, 4)
            }
        }
    }

    private func icon(_ tone: Activity.Tone, _ e: Activity.Event) -> String {
        switch tone {
        case .started: "play.fill"
        case .worked: "checkmark"
        case .failed: e.kind == "timeout" ? "clock.badge.xmark" : "xmark"
        case .waited: "hourglass"
        case .paused: "pause.fill"
        case .plain: e.kind == "left" ? "arrow.uturn.left" : "stop.fill"
        }
    }

    private func tint(_ tone: Activity.Tone) -> Color {
        switch tone {
        case .started, .worked: Palette.working
        case .failed: Palette.accent
        case .waited, .paused: Palette.yellowInk
        case .plain: Palette.ink2
        }
    }
}

// One line of the timeline: what it was about, what happened, then whose and when.
private struct EventRow: View {
    @Environment(PhoneStore.self) private var store
    let title: String
    let text: String?
    let who: String?
    let at: Date
    let icon: String
    let tint: Color
    var res: String? = nil

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: icon).font(.footnote.weight(.semibold)).foregroundStyle(tint)
                .frame(width: 18)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(Typeface.callout).foregroundStyle(Palette.ink)
                if let text { Text(text).font(Typeface.footnote.weight(.medium)).foregroundStyle(tint) }
                Text(meta).font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }

    private var meta: String {
        let time = at.formatted(date: .omitted, time: .shortened)
        return ([who.flatMap { $0.isEmpty ? nil : store.who($0).spoken }, res, time] as [String?]).compactMap { $0 }.joined(separator: " · ")
    }
}
