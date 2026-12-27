import SwiftUI

struct RootView: View {
    @Environment(Store.self) private var store
    @Environment(\.scenePhase) private var phase

    var body: some View {
        Group {
            if !store.located || store.brief == nil, let error = store.problem, error.kind == .notInstalled || error.kind == .noNode {
                CLIProblemView(error: error)
            } else {
                switch store.page.state {
                case .failed(let why): PageProblem(why: why)
                case .loading, .shown: PageView(page: store.page).opacity(store.page.state == .shown ? 1 : 0)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.canvas)
        .ignoresSafeArea()
        // Under 760 points the page takes its phone layout, whose menu would sit under the window's buttons.
        .frame(minWidth: 780, minHeight: 520)
        .tint(Palette.accent)
        // Once: a window opened again shows the page as it was left.
        .task(id: store.located) { if store.located, store.page.state != .shown { store.page.load() } }
        .onChange(of: phase) { _, phase in if phase == .active { store.poke() } }
        .alert("dibs couldn't do that", isPresented: Binding(get: { store.actionError != nil }, set: { if !$0 { store.actionError = nil } })) {
            Button("OK") { store.actionError = nil }
        } message: {
            Text(store.actionError ?? "")
        }
    }
}

// In place of the page when nothing answers at its address.
private struct PageProblem: View {
    @Environment(Store.self) private var store
    let why: String

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(why).font(Typeface.title)
            Text("Turn dibs on in Terminal with dibs on, then try again.").foregroundStyle(Palette.ink2)
            Button("Try again") { store.page.tryAgain() }.buttonStyle(InkButton(prominent: true)).padding(.top, 4)
        }
        .padding(48)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

// Shown in place of a screen when the CLI can't be reached at all.
struct CLIProblemView: View {
    @Environment(Store.self) private var store
    let error: CLIError
    @State private var copied = false

    // The README's install line.
    static let install = "curl -fsSL https://dibs.cc/install.sh | sh"

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title)
                .font(Typeface.title)
            Text(detail)
                .foregroundStyle(.secondary)
                .copyable(detail)
                .fixedSize(horizontal: false, vertical: true)
            if error.kind == .notInstalled {
                HStack(spacing: Space.s) {
                    Text(Self.install)
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(Palette.ink)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .field()
                    Button(copied ? "Copied" : "Copy") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(Self.install, forType: .string)
                        copied = true
                    }
                    .buttonStyle(InkButton())
                }
            }
            Button("Try again") { store.poke() }
                .padding(.top, 4)
        }
        .frame(maxWidth: 520, alignment: .leading)
        .padding(Space.xxl)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var title: String {
        switch error.kind {
        case .notInstalled: "dibs isn't installed"
        case .noNode: "dibs can't find Node"
        case .timedOut: "dibs isn't answering"
        default: "dibs reported an error"
        }
    }

    private var detail: String {
        switch error.kind {
        case .notInstalled:
            "This app shows what the dibs command line sees, and there's no dibs on PATH, in ~/bin or in ~/.local/bin. Run this in Terminal to install it, then try again."
        default:
            error.message
        }
    }
}
