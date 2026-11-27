import SwiftUI

// A section's title on the phone's lists, with how many are in it.
struct SectionHead: View {
    let title: String
    var count: Int? = nil
    var top: CGFloat = 10

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(title).font(Typeface.footnote.weight(.semibold)).foregroundStyle(Palette.ink2)
            if let count, count > 0 {
                Text("\(count)").font(Typeface.footnote.monospacedDigit()).foregroundStyle(Palette.ink3)
            }
        }
        .padding(.top, top).padding(.horizontal, 4)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

// Something wrong on the Mac that holds the person up: what, why, and its one fix. A job it's
// about opens in the job sheet, where it can be stopped.
struct UrgentAlertCard: View {
    @Environment(PhoneStore.self) private var store
    let alert: DibsAlert
    @State private var job: PageBoard.Job?
    @State private var dismissing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HeadLine {
                Label("Alert", systemImage: "exclamationmark.triangle.fill")
                    .font(Typeface.label).tracking(0.4).textCase(.uppercase)
                    .foregroundStyle(Palette.accent)
                    .labelStyle(TightLabel())
            } trail: {
                Text(alert.sinceDate, format: .relative(presentation: .named))
                    .font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
            Text(alert.title).font(Typeface.headline).foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            if let why = alert.why ?? alert.detail {
                Text(why).font(Typeface.callout).foregroundStyle(Palette.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text(alert.fix)
                .font(Typeface.callout).foregroundStyle(Palette.ink)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Palette.sunken, in: .rect(cornerRadius: 10, style: .continuous))
                .accessibilityLabel("Fix: \(alert.fix)")
            buttons
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
        .overlay(alignment: .leading) {
            Capsule().fill(Palette.accent).frame(width: 3).padding(.vertical, 16).accessibilityHidden(true)
        }
        .sheet(item: $job) { j in JobSheet(id: j.id) }
    }

    @ViewBuilder private var buttons: some View {
        let onBoard = alert.job.flatMap { id in store.board?.jobs.first { $0.id == id } }
        if onBoard != nil || store.level.canAct {
            HStack(spacing: 16) {
                AlertFixButton(alert: alert)
                if let onBoard {
                    Button("Open the job") { job = onBoard }.font(Typeface.callout.weight(.semibold))
                }
                Spacer()
                if store.level.canAct {
                    Button(dismissing ? "Dismissing" : "Dismiss") {
                        Task {
                            dismissing = true
                            _ = await store.post("/api/alerts/dismiss", [("id", .string(alert.id))])
                            dismissing = false
                        }
                    }
                    .font(Typeface.callout).foregroundStyle(Palette.ink2)
                    .disabled(dismissing)
                }
            }
            .frame(minHeight: 36)
        }
    }
}

// Work one agent handed over that no agent has taken yet.
struct HandoffCard: View {
    @Environment(PhoneStore.self) private var store
    let h: PageBoard.Handoff
    @State private var more = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HeadLine {
                AgentName(who: store.who(h.from))
            } trail: {
                if let at = h.at {
                    Text(Date(ms: at), format: .relative(presentation: .named)).font(Typeface.footnote).foregroundStyle(Palette.ink3)
                }
            }
            Text(h.title).font(Typeface.headline).foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            if let c = h.context, !c.isEmpty {
                Text(c).font(Typeface.callout).foregroundStyle(Palette.ink2)
                    .lineLimit(more ? nil : 3)
                    .fixedSize(horizontal: false, vertical: true)
                    .onTapGesture { withAnimation(.snappy) { more.toggle() } }
            }
            Text(h.to.map { "\(store.known($0)) hasn't taken this." } ?? "No agent has taken this.")
                .font(Typeface.footnote).foregroundStyle(Palette.yellowInk)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
        .accessibilityElement(children: .combine)
    }
}
