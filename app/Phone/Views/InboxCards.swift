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
        .background(Palette.surface, in: .rect(cornerRadius: 18, style: .continuous))
        .overlay(alignment: .leading) {
            Capsule().fill(Palette.accent).frame(width: 3).padding(.vertical, 16).accessibilityHidden(true)
        }
        .sheet(item: $job) { j in JobSheet(id: j.id) }
    }

    @ViewBuilder private var buttons: some View {
        let onBoard = alert.job.flatMap { id in store.board?.jobs.first { $0.id == id } }
        if onBoard != nil || store.level.canAct {
            HStack(spacing: 16) {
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
            Text(h.to.map { "For \($0). It hasn't picked it up." } ?? "For any agent. None has picked it up.")
                .font(Typeface.footnote).foregroundStyle(Palette.yellowInk)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.surface, in: .rect(cornerRadius: 18, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

// A choice an agent made without asking. Opens its conversation, where a message overrules it.
struct DecisionRow: View {
    let d: Inbox.Decision

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HeadLine {
                AgentName(who: d.who)
            } trail: {
                Text(Date(ms: d.at), format: .relative(presentation: .named)).font(Typeface.footnote).foregroundStyle(Palette.ink3)
            }
            Text(d.text).font(Typeface.callout).foregroundStyle(Palette.ink)
                .lineLimit(3).multilineTextAlignment(.leading)
            if let chose = d.chose {
                (Text(d.pending ? "Leaning to " : "Chose ").foregroundStyle(Palette.ink3) + Text(chose).foregroundStyle(Palette.ink).fontWeight(.semibold))
                    .font(Typeface.footnote)
                    .lineLimit(2)
            }
            if let why = d.why {
                Text(why).font(Typeface.footnote).foregroundStyle(Palette.ink2).lineLimit(2)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the conversation, where a message changes its mind")
    }
}

// The hold on new jobs, with a way to lift it when this phone can.
struct HoldBanner: View {
    @Environment(PhoneStore.self) private var store
    let halt: PageBoard.Halt
    @State private var lifting = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: "pause.circle.fill").foregroundStyle(Palette.yellowInk).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(Jobs.haltLine(halt)).font(Typeface.callout.weight(.medium)).foregroundStyle(Palette.ink)
                Text(Jobs.haltDetail(halt, canLift: store.canTalk)).font(Typeface.footnote).foregroundStyle(Palette.ink2)
                if store.canTalk {
                    Button(lifting ? "Lifting" : "Lift the hold") {
                        Task {
                            lifting = true
                            _ = await store.liftHalt()
                            lifting = false
                        }
                    }
                    .font(Typeface.footnote.weight(.semibold))
                    .disabled(lifting)
                    .padding(.top, 2)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .background(Palette.yellowWash, in: .rect(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .contain)
    }
}
