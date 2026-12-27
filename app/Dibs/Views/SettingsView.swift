import SwiftUI

// What belongs to this app and not to dibs: its notifications, its icon, its version. Everything about dibs is on the page's own Settings.
struct AppSettings: View {
    @Environment(Store.self) private var store
    @State private var icon = IconChoice.current

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.xxl) {
                if let update = store.update { updateCard(update) }
                group("Notify me when") {
                    if store.notificationsOff { NotificationsOff() }
                    VStack(spacing: 0) {
                        toggle("An agent needs your answer", .question, first: true)
                        toggle("The disk is too full for work to start", .disk)
                        toggle("dibs itself has a problem", .broken)
                        toggle("A browser wants to join your account", .account)
                    }
                    .card()
                }
                group("Icon") {
                    HStack(spacing: Space.l) {
                        ForEach(IconChoice.allCases) { choice in
                            Button {
                                icon = choice
                                IconChoice.current = choice
                            } label: {
                                VStack(spacing: Space.s) {
                                    AppIconArt(choice: choice, size: 64)
                                        .padding(4)
                                        .overlay(RoundedRectangle(cornerRadius: 19, style: .continuous)
                                            .strokeBorder(icon == choice ? Palette.accent : .clear, lineWidth: 2.5))
                                    Text(choice.title)
                                        .font(Typeface.small.weight(icon == choice ? .semibold : .regular))
                                        .foregroundStyle(icon == choice ? Palette.ink : Palette.ink2)
                                }
                                .contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                group("Version") {
                    VStack(spacing: 0) {
                        about("This app", UpdateFeed.running, first: true)
                        about("dibs", store.version ?? "Not found")
                        HStack {
                            Text("Look for a new version once a day").foregroundStyle(Palette.ink)
                            Spacer()
                            Toggle("Look for a new version once a day", isOn: Bindable(store).checkUpdates)
                                .toggleStyle(.switch)
                                .labelsHidden()
                        }
                        .padding(.horizontal, Space.l)
                        .padding(.vertical, Space.m)
                        .overlay(alignment: .top) { Rectangle().fill(Palette.hairline).frame(height: 1) }
                    }
                    .card()
                    HStack(spacing: Space.m) {
                        Button(store.updateChecking ? "Checking\u{2026}" : "Check now") { Task { await store.checkForUpdate(byHand: true) } }
                            .buttonStyle(InkButton())
                            .disabled(store.updateChecking)
                        if let note = store.updateNote, store.update == nil {
                            Text(note).font(Typeface.small).foregroundStyle(Palette.ink3)
                        }
                    }
                }
            }
            .padding(Space.xl)
        }
        .frame(width: 480, height: 560)
        .background(Palette.canvas)
        .tint(Palette.accent)
    }

    private func group<C: View>(_ title: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: Space.m) {
            Text(title).font(Typeface.title).foregroundStyle(Palette.ink)
            content()
        }
    }

    private func toggle(_ label: String, _ kind: Alert.Kind, first: Bool = false) -> some View {
        HStack {
            Text(label).foregroundStyle(Palette.ink)
            Spacer()
            Toggle(label, isOn: Binding(get: { !store.muted.contains(kind) }, set: { on in if on { store.muted.remove(kind) } else { store.muted.insert(kind) } }))
                .toggleStyle(.switch)
                .labelsHidden()
        }
        .padding(.horizontal, Space.l)
        .padding(.vertical, Space.m)
        .overlay(alignment: .top) { if !first { Rectangle().fill(Palette.hairline).frame(height: 1) } }
    }

    // A newer build is out: what it is and a link to the DMG. Installing is
    // the person's call, so this never downloads on its own.
    private func updateCard(_ update: UpdateFeed) -> some View {
        HStack(alignment: .top, spacing: Space.l) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Version \(update.version) is out")
                    .font(Typeface.headline)
                    .foregroundStyle(Palette.onYellow)
                Text(update.notes ?? "Download it, open it and drag dibs to Applications to replace this one.")
                    .font(Typeface.small)
                    .foregroundStyle(Palette.onYellow.opacity(0.8))
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: Space.m)
            Button("Download") { NSWorkspace.shared.open(update.url) }
                .buttonStyle(InkButton(prominent: true))
        }
        .padding(Space.l)
        .background(Palette.yellow, in: .rect(cornerRadius: 14, style: .continuous))
    }

    private func about(_ label: String, _ value: String, first: Bool = false) -> some View {
        HStack {
            Text(label).foregroundStyle(Palette.ink)
            Spacer()
            Text(value).foregroundStyle(Palette.ink2)
        }
        .padding(.horizontal, Space.l)
        .padding(.vertical, Space.m)
        .overlay(alignment: .top) { if !first { Rectangle().fill(Palette.hairline).frame(height: 1) } }
    }
}

// macOS has dibs's notifications turned off: say so where it matters, with
// the way to turn them on.
struct NotificationsOff: View {
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Space.m) {
            Text("Notifications are off for dibs in System Settings, so questions only show here in the app.")
                .foregroundStyle(Palette.accentInk)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: Space.s)
            Button("Turn on") {
                NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(Bundle.main.bundleIdentifier ?? "cc.dibs.mac")")!)
            }
            .buttonStyle(InkButton(prominent: true))
            .fixedSize()
        }
        .padding(.horizontal, Space.l)
        .padding(.vertical, Space.m)
        .background(Palette.accentWash, in: .rect(cornerRadius: 12, style: .continuous))
    }
}
