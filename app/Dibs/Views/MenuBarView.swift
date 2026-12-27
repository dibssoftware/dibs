import SwiftUI

// The menu bar item: the icon's ticket, plain while nothing needs the person,
// amber with a count when something does. It lives as long as the app, so it
// also opens the window when a notification is clicked while the window is closed.
struct MenuBarLabel: View {
    @Environment(Store.self) private var store
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        Image(nsImage: Self.glyph(count: store.needs.count))
            .accessibilityLabel("dibs: \(store.headline)")
            .onChange(of: store.openRequest) { _, section in
                guard let section else { return }
                store.openRequest = nil
                openWindow(id: "main")
                store.page.go(section)
                NSApp.activate()
            }
    }

    // A status item shows one image, so the ticket and the count are drawn
    // together. Plain, it's a template the menu bar tints like its neighbors;
    // with a count it takes the logo's red so it stands out.
    static func glyph(count: Int) -> NSImage {
        let label = count > 0 ? "\(count)" as NSString : nil
        let font = NSFont.systemFont(ofSize: 12, weight: .semibold)
        let textWidth = label.map { ceil($0.size(withAttributes: [.font: font]).width) + 4 } ?? 0
        let size = NSSize(width: 19 + textWidth, height: 16)
        let image = NSImage(size: size, flipped: false) { _ in
            let color = count > 0 ? Palette.rgb(0xF0281E) : NSColor.black
            let ticket = NSBezierPath(roundedRect: NSRect(x: 1, y: 3, width: 17, height: 10.5), xRadius: 2.2, yRadius: 2.2)
            ticket.append(NSBezierPath(ovalIn: NSRect(x: -1.6, y: 5.6, width: 5.2, height: 5.2)).reversed)
            ticket.append(NSBezierPath(ovalIn: NSRect(x: 15.4, y: 5.6, width: 5.2, height: 5.2)).reversed)
            color.setFill()
            ticket.fill()
            // The perforation, punched out.
            NSGraphicsContext.current?.compositingOperation = .destinationOut
            for i in 0..<4 { NSBezierPath(ovalIn: NSRect(x: 5.6, y: 4.4 + CGFloat(i) * 2.2, width: 1.3, height: 1.3)).fill() }
            NSGraphicsContext.current?.compositingOperation = .sourceOver
            if let label {
                label.draw(at: NSPoint(x: 22, y: 1), withAttributes: [.font: font, .foregroundColor: color])
            }
            return true
        }
        image.isTemplate = count == 0
        return image
    }
}

struct MenuBarView: View {
    @Environment(Store.self) private var store
    @Environment(\.openWindow) private var openWindow
    // As many as fit a menu; the rest are on Home.
    private static let shown = 4

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let error = store.problem, store.brief == nil {
                Text(error.kind == .notInstalled ? "dibs isn't installed." : error.message)
                    .foregroundStyle(Palette.ink2)
                    .lineLimit(3)
                    .padding(Space.l)
            } else {
                VStack(alignment: .leading, spacing: Space.xs) {
                    Text(store.headline)
                        .font(Typeface.title)
                        .foregroundStyle(store.needs.isEmpty ? Palette.ink : Palette.accentInk)
                    Text(store.detail)
                        .font(Typeface.small)
                        .foregroundStyle(Palette.ink2)
                }
                .padding(Space.l)
                // What a click here did, or why it didn't: the window may be closed.
                if let said = store.actionError ?? store.lastAction {
                    Divider().overlay(Palette.hairline)
                    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                        Text(said)
                            .font(Typeface.small)
                            .foregroundStyle(store.actionError == nil ? Palette.ink2 : Palette.accentInk)
                            .fixedSize(horizontal: false, vertical: true)
                        if store.actionError != nil {
                            Spacer(minLength: Space.s)
                            Button("OK") { store.actionError = nil }.buttonStyle(InkButton())
                        }
                    }
                    .padding(.horizontal, Space.l)
                    .padding(.vertical, Space.m)
                }
                ForEach(store.needs.prefix(Self.shown)) { need in
                    Divider().overlay(Palette.hairline)
                    MenuNeed(need: need) { open(.home) }
                        .padding(.horizontal, Space.l)
                        .padding(.vertical, Space.m)
                }
                if store.needs.count > Self.shown {
                    Divider().overlay(Palette.hairline)
                    Text("\(store.needs.count - Self.shown) more on Home")
                        .font(Typeface.small)
                        .foregroundStyle(Palette.ink2)
                        .padding(.horizontal, Space.l)
                        .padding(.vertical, Space.s)
                }
            }
            Divider().overlay(Palette.hairline)
            HStack {
                Button("Open dibs") { open(.home) }
                    .buttonStyle(InkButton())
                    .keyboardShortcut("o")
                Spacer()
                Button("Quit") { NSApp.terminate(nil) }
                    .keyboardShortcut("q")
                    .buttonStyle(.plain)
                    .foregroundStyle(Palette.ink3)
            }
            .padding(.horizontal, Space.l)
            .padding(.vertical, Space.m)
        }
        .frame(width: 360, alignment: .leading)
        .background(Palette.canvas)
        .onAppear { store.menuOpen = true }
        .onDisappear {
            store.menuOpen = false
            // Seen here already: it shouldn't pop up later in the window as if new.
            store.actionError = nil
        }
    }

    private func open(_ section: Store.Section) {
        openWindow(id: "main")
        store.page.go(section)
        NSApp.activate()
    }
}

// One thing that needs the person: who, what, and the answers to pick from. Other words need the window.
private struct MenuNeed: View {
    @Environment(Store.self) private var store
    let need: Brief.Need
    let open: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            Text(store.title(need)).font(Typeface.headline).foregroundStyle(Palette.ink)
            Text(need.words).font(Typeface.body).foregroundStyle(Palette.ink2).lineLimit(5)
            HStack(spacing: Space.s) {
                ForEach((need.options ?? []).prefix(3), id: \.self) { option in
                    Button(option) { Task { await store.answer(need, option) } }
                        .buttonStyle(InkButton(prominent: option == need.recommend))
                }
                switch need.kind {
                case "halt": Button("Let new jobs start") { Task { await store.liftHalt() } }.buttonStyle(InkButton(prominent: true))
                case "disk", "dibs", "note": Button("Hide") { Task { await store.hide(need) } }.buttonStyle(InkButton())
                default: Button("Reply\u{2026}", action: open).buttonStyle(InkButton(prominent: need.options?.isEmpty ?? true))
                }
            }
            .lineLimit(1)
            .disabled(store.running.contains(need.id))
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}
