import AVFoundation
import SwiftUI

// Pairing: scan the QR code dibs pair --remote shows, or type the code beside it.
struct PairView: View {
    @Environment(PhoneStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    var sheet = false
    @State private var code = ""
    @State private var busy = false
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    if !sheet { intro }
                    step(1, "On your Mac, run") {
                        Text("dibs pair --remote --allow-talk")
                            .font(.system(.callout, design: .monospaced).weight(.semibold))
                            // One line: a flag broken across two reads as two words.
                            .lineLimit(1)
                            .minimumScaleFactor(0.5)
                            .textSelection(.enabled)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 11)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Palette.sunken, in: .rect(cornerRadius: 10, style: .continuous))
                    }
                    if Self.hasCamera {
                        step(2, "Scan the QR code it shows") {
                            QRScanner { scanned in
                                guard !busy, let link = PairLink.parse(scanned) else { return }
                                Task { await run { try await store.pair(link) } }
                            }
                            .frame(height: 220)
                            .clipShape(.rect(cornerRadius: 16, style: .continuous))
                        }
                    }
                    step(Self.hasCamera ? 3 : 2, Self.hasCamera ? "Or type the code under it" : "Type the code it shows") { codeField }
                    if busy {
                        HStack(spacing: 8) {
                            ProgressView()
                            Text("Pairing with your Mac.").font(Typeface.callout).foregroundStyle(Palette.ink2)
                        }
                    }
                    if let failure {
                        Text(failure).font(Typeface.callout).foregroundStyle(Palette.accent)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(20)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Palette.canvas)
            .navigationTitle(sheet ? "Pair another Mac" : "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if sheet { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            }
        }
    }

    static let hasCamera = AVCaptureDevice.default(for: .video) != nil

    // The first thing a new phone sees: what this is for, in one breath.
    private var intro: some View {
        VStack(alignment: .leading, spacing: 10) {
            Image("LaunchIcon")
                .resizable()
                .scaledToFit()
                .frame(width: 52, height: 52)
                .clipShape(.rect(cornerRadius: 12, style: .continuous))
                .accessibilityHidden(true)
            Text("Your agents, on your phone")
                .font(Typeface.largeTitle)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Text("Answer their questions and read what they tell you, from anywhere. Pair once with your Mac.")
                .font(Typeface.body)
                .foregroundStyle(Palette.ink2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, 8)
    }

    private func step<Content: View>(_ n: Int, _ title: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("\(n)")
                    .font(Typeface.footnote.weight(.bold).monospacedDigit())
                    .foregroundStyle(Palette.ink2)
                    .frame(minWidth: 22, minHeight: 22)
                    .background(Palette.sunken, in: Circle())
                    .accessibilityHidden(true)
                Text(title).font(Typeface.headline).foregroundStyle(Palette.ink)
                    .accessibilityLabel("Step \(n): \(title)")
            }
            content()
        }
    }

    private var codeField: some View {
        HStack(spacing: 10) {
            TextField("7KQM-2XRP-9DHT", text: $code)
                .font(Typeface.code)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit { pairCode() }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(Palette.surface, in: .rect(cornerRadius: 12, style: .continuous))
                .accessibilityLabel("Pairing code")
            Button("Pair") { pairCode() }
                .font(Typeface.headline)
                .buttonStyle(.glassProminent)
                .disabled(busy || TypedCode.normalize(code).count != 12)
        }
    }

    private func pairCode() {
        let typed = code
        Task { await run { try await store.pair(code: typed) } }
    }

    private func run(_ work: () async throws -> Void) async {
        busy = true
        failure = nil
        defer { busy = false }
        do {
            try await work()
            if sheet { dismiss() }
        } catch let e as TypedCode.Failure {
            failure = e.sentence
        } catch let e as RelayError {
            failure = Self.sentence(e)
        } catch {
            failure = "Pairing failed. Run dibs pair --remote --allow-talk for a new code and try again."
        }
    }

    // The app's own words for each failure; nothing the relay sends is shown.
    static func sentence(_ e: RelayError) -> String {
        switch e.code {
        case .pairExpired: "That code was already used or has expired. Run dibs pair --remote --allow-talk for a new one."
        case .impostor: "The Mac that answered isn't the one in the code, so this phone refused it. Nothing was sent."
        case .offline: "Your Mac isn't connected. Is the relay running there? (dibs service status relay)"
        case .timeout: "Your Mac took too long to answer. Try again."
        default: "Pairing failed. Run dibs pair --remote --allow-talk for a new code and try again."
        }
    }
}

// The camera, reading QR codes. With no camera (the Simulator) or no permission it
// says so in one line, and the code field below still works.
struct QRScanner: UIViewRepresentable {
    var found: (String) -> Void

    func makeUIView(context: Context) -> ScannerView {
        let v = ScannerView()
        v.found = found
        v.start()
        return v
    }

    func updateUIView(_ v: ScannerView, context: Context) { v.found = found }

    static func dismantleUIView(_ v: ScannerView, coordinator: ()) { v.stop() }

    final class ScannerView: UIView, AVCaptureMetadataOutputObjectsDelegate {
        var found: ((String) -> Void)?
        private let session = AVCaptureSession()
        private let preview = AVCaptureVideoPreviewLayer()
        private let note = UILabel()

        override init(frame: CGRect) {
            super.init(frame: frame)
            backgroundColor = UIColor(Palette.sunken)
            preview.videoGravity = .resizeAspectFill
            layer.addSublayer(preview)
            note.numberOfLines = 0
            note.textAlignment = .center
            note.font = .preferredFont(forTextStyle: .callout)
            note.textColor = UIColor(Palette.ink2)
            addSubview(note)
        }

        required init?(coder: NSCoder) { nil }

        override func layoutSubviews() {
            super.layoutSubviews()
            preview.frame = bounds
            note.frame = bounds.insetBy(dx: 24, dy: 24)
        }

        func start() {
            // The Simulator, or a device without a camera: say so before asking for permission.
            guard AVCaptureDevice.default(for: .video) != nil else { return say("No camera here. Type the code instead.") }
            switch AVCaptureDevice.authorizationStatus(for: .video) {
            case .authorized: configure()
            case .notDetermined:
                AVCaptureDevice.requestAccess(for: .video) { ok in
                    Task { @MainActor in ok ? self.configure() : self.say("To scan, allow the camera in Settings. Or type the code.") }
                }
            default: say("To scan, allow the camera in Settings. Or type the code.")
            }
        }

        private func configure() {
            guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera),
                  session.canAddInput(input) else { return say("No camera here. Type the code instead.") }
            session.addInput(input)
            let output = AVCaptureMetadataOutput()
            guard session.canAddOutput(output) else { return say("No camera here. Type the code instead.") }
            session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main)
            output.metadataObjectTypes = [.qr]
            preview.session = session
            // startRunning blocks while the camera spins up: never on the main thread.
            let r = Running(session: session)
            DispatchQueue.global(qos: .userInitiated).async { r.session.startRunning() }
        }

        func stop() {
            let r = Running(session: session)
            DispatchQueue.global(qos: .utility).async { r.session.stopRunning() }
        }

        private func say(_ text: String) { note.text = text }

        nonisolated func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
            let text = objects.compactMap { ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }.first
            guard let text else { return }
            MainActor.assumeIsolated { found?(text) }
        }
    }
}

// The capture session, handed to the queue that starts and stops it, its only other user.
private struct Running: @unchecked Sendable {
    let session: AVCaptureSession
}
