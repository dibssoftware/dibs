import SwiftUI

// How the Mac is doing: what's wrong in plain sentences, then memory, disk, swap and load
// against the lines where dibs holds work back, and the speed it runs at.
struct MacHealth: View {
    @Environment(PhoneStore.self) private var store
    let board: MacInfo.Board?
    let maxLoad: Double?
    let pace: String?

    var body: some View {
        if let board {
            // A Mac that sends the person's list has said what's wrong already, above this.
            let problems = board.told ? [] : MacInfo.problems(board.machine, limits: board.limits, maxLoad: maxLoad)
            let fine = problems.isEmpty && MacInfo.openAlerts(board.alerts).allSatisfy { $0.level != "urgent" }
            MacCard {
                VStack(alignment: .leading, spacing: 6) {
                    Text(fine ? "Running fine" : problems.isEmpty ? "Room on this Mac" : "Needs a look")
                        .font(Typeface.title.weight(.semibold))
                        .foregroundStyle(problems.isEmpty ? Palette.ink : Palette.accent)
                    ForEach(problems, id: \.self) { Text($0).font(Typeface.callout).foregroundStyle(Palette.ink) }
                }
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine)
                ForEach(MacInfo.gauges(board.machine, limits: board.limits, maxLoad: maxLoad)) { g in
                    MacRule()
                    MacGaugeRow(g: g)
                }
                if let pace {
                    MacRule()
                    HeadLine {
                        Text("Speed").font(Typeface.callout.weight(.medium)).foregroundStyle(Palette.ink)
                    } trail: {
                        Text(Speed(pace).title).font(Typeface.callout).foregroundStyle(Palette.ink2)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        } else if store.connectionLine == nil {
            MacCard {
                ProgressView().frame(maxWidth: .infinity)
                    .accessibilityLabel("Reading the Mac")
            }
        }
    }
}

private struct MacGaugeRow: View {
    let g: MacInfo.Gauge

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HeadLine {
                Text(g.name).font(Typeface.callout.weight(.medium)).foregroundStyle(Palette.ink)
            } trail: {
                Text(g.value).font(Typeface.callout).foregroundStyle(g.bad ? Palette.accent : Palette.ink2)
            }
            Rectangle().fill(Palette.sunken)
                .overlay {
                    Rectangle().fill(g.bad ? Palette.accent : g.fill > 0.75 ? Palette.yellow : Palette.working)
                        .scaleEffect(x: max(0.02, g.fill), y: 1, anchor: .leading)
                }
                .frame(height: 6)
                .clipShape(.capsule)
                .accessibilityHidden(true)
            if let note = g.note { MacNote(note, color: Palette.ink3) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(g.name), \(g.value)\(g.bad ? ", too low" : "")")
        .accessibilityValue(g.note ?? "")
    }
}

// dibs's alerts: what's wrong and its one fix, open ones first. Dismissing one hides it here,
// on the page and in the Mac app until it fires again; fixed and dismissed ones fold away.
struct MacAlerts: View {
    @Environment(PhoneStore.self) private var store
    let alerts: [DibsAlert]
    let reread: () async -> Void
    @State private var dismissed: Set<String> = []
    @State private var showPast = false

    var body: some View {
        let open = MacInfo.openAlerts(alerts).filter { !dismissed.contains($0.id) }
        let past = MacInfo.pastAlerts(alerts)
        if !open.isEmpty || !past.isEmpty {
            MacHeader(title: "Problems")
            ForEach(open) { a in MacAlertCard(a: a) { await dismiss(a) } }
            if !past.isEmpty {
                MacCard {
                    DisclosureGroup(isExpanded: $showPast) {
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(past) { a in
                                MacRule()
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(a.title).font(Typeface.callout).foregroundStyle(Palette.ink)
                                    MacNote(MacInfo.pastLine(a), color: Palette.ink3)
                                }
                                .accessibilityElement(children: .combine)
                            }
                        }
                        .padding(.top, 8)
                    } label: {
                        Text(open.isEmpty ? "No open alerts. \(past.count) earlier" : "\(past.count) earlier")
                            .font(Typeface.callout.weight(.medium)).foregroundStyle(Palette.ink)
                    }
                    .tint(Palette.ink2)
                }
            }
        }
    }

    private func dismiss(_ a: DibsAlert) async {
        guard await store.post("/api/alerts/dismiss", a.dismissal) else { return }
        dismissed.insert(a.id)
        await reread()
    }
}

private struct MacAlertCard: View {
    @Environment(PhoneStore.self) private var store
    let a: DibsAlert
    let dismiss: () async -> Void
    @State private var busy = false

    var body: some View {
        MacCard {
            VStack(alignment: .leading, spacing: 6) {
                HeadLine {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Circle().fill(a.level == "urgent" ? Palette.accent : a.level == "warn" ? Palette.yellow : Palette.ink3)
                            .frame(width: 8, height: 8)
                            .accessibilityLabel(a.level == "urgent" ? "Urgent" : "")
                        Text(a.title).font(Typeface.headline).foregroundStyle(Palette.ink)
                    }
                } trail: {
                    // A line that's waiting says how long itself.
                    if a.ids == nil || a.cause != "wait" { Text(Format.stamp(a.sinceDate)).font(Typeface.footnote).foregroundStyle(Palette.ink3) }
                }
                if let why = a.why { Text(why).font(Typeface.callout).foregroundStyle(Palette.ink2) }
                Text(a.fix).font(Typeface.callout).foregroundStyle(Palette.ink)
                // The jobs it holds back.
                if let detail = a.detail { Text(detail).font(Typeface.callout).foregroundStyle(Palette.ink2) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityElement(children: .combine)
            AlertFixButton(alert: a)
            // Failed jobs stand for no alert of their own to hide.
            if store.level.canAct, a.ids?.isEmpty != true {
                Button {
                    busy = true
                    Task {
                        await dismiss()
                        busy = false
                    }
                } label: {
                    Text("Hide for a day").font(Typeface.callout.weight(.semibold))
                }
                .buttonStyle(.dibs)
                .foregroundStyle(Palette.ink)
                .disabled(busy)
                .accessibilityHint("Hides it until it happens again")
            }
        }
    }
}
