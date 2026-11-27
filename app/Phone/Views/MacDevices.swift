import SwiftUI

// Who can reach this Mac: phones and browsers paired through the relay, and what each may do.
// Signing one out tells no agent anything, but it cuts a person off, so it takes Face ID.
struct MacDevices: View {
    @Environment(PhoneStore.self) private var store
    let devices: [MacInfo.Device]?
    let reread: () async -> Void
    @State private var leaving: MacInfo.Device?
    @State private var gone: Set<String> = []

    var body: some View {
        if let devices {
            let did = store.current?.record.did
            let shown = MacInfo.devices(devices, did: did).filter { !gone.contains($0.id) }
            MacHeader(title: "Signed in")
            MacCard {
                ForEach(Array(shown.enumerated()), id: \.element.id) { i, d in
                    if i > 0 { MacRule() }
                    row(d, mine: MacInfo.isThisPhone(d, did: did))
                }
                if !store.level.canTalk {
                    MacNote("This phone can read but not reply, so it can't sign devices out.", color: Palette.ink3)
                }
            }
            .confirmationDialog("Sign out \(leaving?.name ?? "this device")?", isPresented: Binding(get: { leaving != nil }, set: { if !$0 { leaving = nil } }),
                                titleVisibility: .visible) {
                Button("Sign out", role: .destructive) {
                    if let d = leaving { Task { await signOut(d) } }
                }
            } message: {
                Text("It can't reach \(store.current?.title ?? "this Mac") again until it's paired on the Mac.")
            }
        }
    }

    private func row(_ d: MacInfo.Device, mine: Bool) -> some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(d.name).font(Typeface.headline).foregroundStyle(Palette.ink).lineLimit(2)
                    if mine {
                        Text("THIS PHONE").font(Typeface.label).tracking(0.6).foregroundStyle(Palette.working).fixedSize()
                    }
                }
                Text(d.level).font(Typeface.callout).foregroundStyle(Palette.ink2)
                let seen = MacInfo.lastSeen(d)
                if !seen.isEmpty { MacNote(seen, color: Palette.ink3) }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("\(d.name)\(mine ? ", this phone" : ""). \(d.level). \(MacInfo.lastSeen(d))")
            Spacer(minLength: 0)
            if !mine, store.level.canTalk {
                Button("Sign out") { leaving = d }
                    .font(Typeface.footnote.weight(.semibold))
                    .buttonStyle(.dibs)
                    .foregroundStyle(Palette.ink)
                    .accessibilityLabel("Sign out \(d.name)")
                    .accessibilityHint("Asks for Face ID")
            }
        }
    }

    private func signOut(_ d: MacInfo.Device) async {
        if await store.signOut(device: d.id) {
            gone.insert(d.id)
            await reread()
        }
    }
}

// The Macs this phone is paired with: switch, pair another, or remove this one (MacMenu's
// choices, kept here too so the Mac tab is the one place for them).
struct MacSwitch: View {
    @Environment(PhoneStore.self) private var store
    @State private var pairing = false
    @State private var forgetting: PairedMac?

    var body: some View {
        MacHeader(title: "Macs on this phone")
        MacCard {
            ForEach(store.macs) { m in
                Button { store.select(m.id) } label: {
                    HStack {
                        Image(systemName: "desktopcomputer").foregroundStyle(Palette.ink2).accessibilityHidden(true)
                        Text(m.title).font(Typeface.body).foregroundStyle(Palette.ink)
                        Spacer()
                        if m.id == store.current?.id { Image(systemName: "checkmark").foregroundStyle(Palette.ink).accessibilityHidden(true) }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(m.id == store.current?.id ? .isSelected : [])
                MacRule()
            }
            if let limit = store.level.limit { MacNote(limit) }

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { buttons }
                VStack(alignment: .leading, spacing: 10) { buttons }
            }
        }
        .sheet(isPresented: $pairing) { PairView(sheet: true) }
        .confirmationDialog("Remove \(forgetting?.title ?? "this Mac")?", isPresented: Binding(get: { forgetting != nil }, set: { if !$0 { forgetting = nil } }),
                            titleVisibility: .visible) {
            Button("Remove", role: .destructive) {
                if let id = forgetting?.id { store.forget(id) }
            }
        } message: {
            Text("This phone stops reaching it. The Mac still lists the phone until it's signed out there.")
        }
    }

    @ViewBuilder
    private var buttons: some View {
        Button { pairing = true } label: {
            Label("Pair another Mac", systemImage: "plus").font(Typeface.callout.weight(.semibold))
        }
        .buttonStyle(.dibs)
        .foregroundStyle(Palette.ink)
        if let mac = store.current {
            Button(role: .destructive) { forgetting = mac } label: {
                Label("Remove", systemImage: "minus.circle").font(Typeface.callout.weight(.semibold))
            }
            .buttonStyle(.dibs)
            .accessibilityLabel("Remove \(mac.title) from this phone")
        }
    }
}

// What a phone can't do, and why, so nothing looks missing.
struct MacOnly: View {
    var body: some View {
        MacHeader(title: "Only on the Mac")
        MacCard {
            ForEach(Array(MacInfo.macOnly.enumerated()), id: \.offset) { i, x in
                if i > 0 { MacRule() }
                VStack(alignment: .leading, spacing: 3) {
                    Text(x.what).font(Typeface.callout.weight(.medium)).foregroundStyle(Palette.ink)
                    MacNote(x.why)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

// What this phone does on its own, apart from any Mac.
struct PhoneSettings: View {
    @AppStorage(LiveRunning.setting) private var liveOn = true

    var body: some View {
        MacHeader(title: "This \(UIDevice.current.model)")
        MacCard {
            Toggle(isOn: $liveOn) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Agents on the Lock Screen").font(Typeface.body).foregroundStyle(Palette.ink)
                    MacNote("What an agent is doing shows there and in the Dynamic Island while it works.")
                }
            }
            .tint(Palette.working)
        }
    }
}
