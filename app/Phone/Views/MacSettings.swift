import SwiftUI
import UIKit

// The Mac's settings a phone may change (src/web.mjs REMOTE_ACT): its speed, agents held back,
// the person's working hours. Then the subagent limit, read only, and what reaches this phone.
struct MacSettings: View {
    @Environment(PhoneStore.self) private var store
    let settings: MacInfo.Settings?
    let caps: [MacInfo.Cap]
    let reread: () async -> Void

    var body: some View {
        if let s = settings {
            MacHeader(title: "Speed")
            MacSpeedCard(pace: s.pace?.pace, reread: reread)
            if !caps.isEmpty {
                MacHeader(title: "Held back")
                MacCapsCard(caps: caps)
            }
            if let g = s.hook {
                MacHeader(title: "Subagents")
                MacCard {
                    Text(g.subagents.map { "At most \($0.slots) at once, across every session." } ?? "No limit.")
                        .font(Typeface.callout).foregroundStyle(Palette.ink)
                    MacNote("Change it on the Mac: agents.slots in config.json.", color: Palette.ink3)
                }
                .accessibilityElement(children: .combine)
            }
            MacHeader(title: "Working hours")
            MacHoursCard(hours: s.hours, reread: reread)
        }
        MacHeader(title: "Notifications on this phone")
        MacNotifyCard()
    }
}

private struct MacSpeedCard: View {
    @Environment(PhoneStore.self) private var store
    let pace: String?
    let reread: () async -> Void
    @State private var picked: String?

    var body: some View {
        let now = picked ?? pace
        MacCard {
            ForEach(Array(Speed.all.enumerated()), id: \.element.pace) { i, sp in
                if i > 0 { MacRule() }
                Button { Task { await set(sp.pace) } } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(sp.title).font(Typeface.headline).foregroundStyle(Palette.ink)
                            MacNote(sp.line)
                        }
                        Spacer(minLength: 8)
                        if now == sp.pace { Image(systemName: "checkmark").foregroundStyle(Palette.accent).accessibilityHidden(true) }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(!store.level.canAct)
                .accessibilityAddTraits(now == sp.pace ? .isSelected : [])
            }
            if now == nil { MacNote("Not set, so config.json decides and nothing limits the load.", color: Palette.ink3) }
            if !store.level.canAct { MacNote("Changing it takes a phone paired with --allow-actions.", color: Palette.ink3) }
        }
    }

    private func set(_ p: String) async {
        guard p != (picked ?? pace) else { return }
        let was = picked
        picked = p
        if await store.post("/api/pace", [("pace", .string(p))]) { await reread() } else { picked = was }
    }
}

private struct MacCapsCard: View {
    @Environment(PhoneStore.self) private var store
    let caps: [MacInfo.Cap]
    @State private var lifted: Set<String> = []

    var body: some View {
        MacCard {
            ForEach(Array(caps.filter { !lifted.contains($0.who) }.enumerated()), id: \.element.id) { i, c in
                if i > 0 { MacRule() }
                VStack(alignment: .leading, spacing: 4) {
                    Text(c.who).font(Typeface.headline).foregroundStyle(Palette.ink)
                    MacNote(c.line)
                }
                .accessibilityElement(children: .combine)
                if store.level.canAct {
                    Button("Let it run normally") { Task { await lift(c) } }
                        .font(Typeface.callout.weight(.semibold))
                        .buttonStyle(.glass)
                        .foregroundStyle(Palette.ink)
                }
            }
        }
    }

    private func lift(_ c: MacInfo.Cap) async {
        if await store.post("/api/cap", [("agent", .string(c.who)), ("prio", .string("off"))]) { lifted.insert(c.who) }
    }
}

private struct MacHoursCard: View {
    @Environment(PhoneStore.self) private var store
    let hours: MacInfo.Hours?
    let reread: () async -> Void
    @State private var on = false
    @State private var from = MacInfo.date("09:00") ?? .now
    @State private var to = MacInfo.date("23:00") ?? .now
    @State private var busy = false

    var body: some View {
        let wanted = on ? MacInfo.hours(from: from, to: to) : nil
        let had = hours.map { "\($0.start)-\($0.end)" }
        MacCard {
            Toggle(isOn: $on) {
                Text("Quiet outside working hours").font(Typeface.callout.weight(.medium)).foregroundStyle(Palette.ink)
            }
            .tint(Palette.accent)
            .disabled(!store.level.canAct)
            if on {
                Group {
                    DatePicker("From", selection: $from, displayedComponents: .hourAndMinute)
                    DatePicker("To", selection: $to, displayedComponents: .hourAndMinute)
                }
                .font(Typeface.callout)
                .disabled(!store.level.canAct)
            }
            MacNote(MacInfo.hoursLine(hours))
            if wanted != had, store.level.canAct {
                Button(on ? "Save hours" : "Turn off") { Task { await save(wanted ?? "off") } }
                    .font(Typeface.callout.weight(.semibold))
                    .buttonStyle(.glassProminent)
                    .disabled(busy)
            }
        }
        .onAppear(perform: fill)
        .onChange(of: hours) { fill() }
    }

    private func fill() {
        on = hours != nil
        if let h = hours {
            from = MacInfo.date(h.start) ?? from
            to = MacInfo.date(h.end) ?? to
        }
    }

    private func save(_ value: String) async {
        busy = true
        if await store.post("/api/hours", [("hours", .string(value))]) { await reread() }
        busy = false
    }
}

// What the Mac sends this phone (src/push.mjs). Whether iOS lets them through is iOS's to show:
// asking it here would put up its permission prompt on a phone that hasn't answered yet.
private struct MacNotifyCard: View {
    @Environment(\.openURL) private var openURL

    var body: some View {
        MacCard {
            VStack(alignment: .leading, spacing: 4) {
                Text("This phone hears about").font(Typeface.callout.weight(.medium)).foregroundStyle(Palette.ink)
                ForEach(Self.kinds, id: \.self) { k in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("-").foregroundStyle(Palette.ink3).accessibilityHidden(true)
                        Text(k).foregroundStyle(Palette.ink)
                    }
                    .font(Typeface.callout)
                }
            }
            .accessibilityElement(children: .combine)
            MacNote("Outside working hours, only urgent questions come through.")
            Button("Turn them on or off in iOS Settings") {
                if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
            }
            .font(Typeface.callout.weight(.semibold))
            .buttonStyle(.glass)
            .foregroundStyle(Palette.ink)
        }
    }

    static let kinds = [
        "Questions only you can answer",
        "Notes and replies from agents",
        "Handoffs no agent took in 10 minutes",
        "An agent holding new jobs",
    ]
}
