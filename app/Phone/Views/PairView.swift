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
                VStack(alignment: .leading, spacing: 20) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("On your Mac, run").font(Typeface.callout).foregroundStyle(Palette.ink2)
                        Text("dibs pair --remote --allow-talk")
                            .font(.system(.body, design: .monospaced).weight(.semibold))
                            // One line: a flag broken across two reads as two words.
                            .lineLimit(1)
                            .minimumScaleFactor(0.6)
                            .textSelection(.enabled)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Palette.sunken, in: .rect(cornerRadius: 10))
                        Text("Then scan the QR code it shows, or type the code under it.")
                            .font(Typeface.callout).foregroundStyle(Palette.ink2)
                    }
                    QRScanner { scanned in
                        guard !busy, let link = PairLink.parse(scanned) else { return }
                        Task { await run { try await store.pair(link) } }
                    }
                    .frame(height: 260)
                    .clipShape(.rect(cornerRadius: 16))
                    codeField
                    if busy {
                        HStack(spacing: 8) {
                            ProgressView()
                            Text("Pairing with your Mac.").font(Typeface.callout).foregroundStyle(Palette.ink2)
                        }
                    }
                    if let failure {
                        Text(failure).font(Typeface.callout).foregroundStyle(Palette.accent)
                    }
                }
                .padding(20)
            }
            .background(Palette.canvas)
            .navigationTitle("Pair with your Mac")
            .toolbar {
                if sheet { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            }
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
                .background(Palette.surface, in: .rect(cornerRadius: 12))
                .accessibilityLabel("Pairing code")
            Button("Pair") { pairCode() }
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
