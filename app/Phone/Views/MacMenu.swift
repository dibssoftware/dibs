import SwiftUI

// The Mac these screens are about, and the others paired with this phone.
struct MacMenu: ToolbarContent {
    @Environment(PhoneStore.self) private var store
    @State private var pairing = false
    @State private var forgetting: PairedMac?

    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                if store.macs.count > 1 {
                    Picker("Mac", selection: Binding(get: { store.current?.id ?? "" }, set: { store.select($0) })) {
                        ForEach(store.macs) { Text($0.title).tag($0.id) }
                    }
                }
                Button("Pair another Mac", systemImage: "plus") { pairing = true }
                if let mac = store.current {
                    Button("Remove \(mac.title) from this phone", systemImage: "minus.circle", role: .destructive) { forgetting = mac }
                }
            } label: {
                Label(store.current?.title ?? "Mac", systemImage: "desktopcomputer")
                    .labelStyle(.titleAndIcon)
            }
            .sheet(isPresented: $pairing) { PairView(sheet: true) }
            .confirmationDialog("Remove \(forgetting?.title ?? "this Mac")?", isPresented: Binding(get: { forgetting != nil }, set: { if !$0 { forgetting = nil } }),
                                titleVisibility: .visible) {
                Button("Remove", role: .destructive) {
                    if let id = forgetting?.id { store.forget(id) }
                }
            } message: {
                Text("This phone stops reaching it. To take the phone off the Mac too, run dibs pair --revoke there.")
            }
        }
    }
}

// The connection's one line, when there's something to say.
struct ConnectionLine: View {
    @Environment(PhoneStore.self) private var store

    var body: some View {
        if let line = store.connectionLine {
            Text(line)
                .font(Typeface.footnote)
                .foregroundStyle(Palette.ink2)
                .listRowBackground(Color.clear)
        }
    }
}
