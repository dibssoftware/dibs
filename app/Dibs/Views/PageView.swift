import AppKit
import SwiftUI
import WebKit

// The window: the same page the person's browser and phone show (web/), signed in by itself.
// Until 0.0.206 the app drew every screen again in Swift, and each one fell behind the page's.
@MainActor
@Observable
final class Page: NSObject {
    // DIBS_PAGE: a test's own page.
    static let address = URL(string: ProcessInfo.processInfo.environment["DIBS_PAGE"] ?? "http://127.0.0.1:7421/")!

    enum State: Equatable { case loading, shown, failed(String) }
    private(set) var state = State.loading

    @ObservationIgnored let web: WKWebView
    // A one-time code for the page (dibs pair), and the page's service (dibs service install web).
    @ObservationIgnored var newCode: () async -> String? = { nil }
    @ObservationIgnored var start: () async -> Bool = { false }
    @ObservationIgnored private var started = false
    @ObservationIgnored private var wanted: Store.Section?
    @ObservationIgnored private var signedAt = Date.distantPast
    @ObservationIgnored private var saved: URL?

    override init() {
        let config = WKWebViewConfiguration()
        // Room for the window's three buttons, which sit on the page's menu.
        config.userContentController.addUserScript(WKUserScript(source: "document.documentElement.classList.add('in-app')", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: .zero, configuration: config)
        super.init()
        config.userContentController.add(Ear(self), name: "dibs")
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsMagnification = true
        web.underPageBackgroundColor = NSColor(Palette.canvas)
    }

    func load() {
        state = .loading
        web.load(URLRequest(url: Self.address))
    }

    // One of the page's screens, by the name it has in the page's address. Asked for while the page is
    // still coming, as when a notification opens the window, it waits for it.
    func go(_ section: Store.Section) {
        guard state == .shown else { return wanted = section }
        web.evaluateJavaScript("location.hash = '\(section.rawValue)'")
    }

    // The page has no sign-in kept, or dibs forgot it: a code, used at once. Not twice in a row,
    // so a code that isn't taken ends at the page's own sign-in instead of going round.
    fileprivate func signIn() async {
        guard Date.now.timeIntervalSince(signedAt) > 20, let code = await newCode() else { return }
        signedAt = .now
        _ = try? await web.evaluateJavaScript("location.hash = 'code=\(code.filter { $0.isLetter || $0.isNumber || $0 == "-" })'; location.reload(); 0")
    }

    // Nothing answers: dibs's page is off, as on a Mac where dibs was only just installed. Started once.
    private func down(_ error: Error) async {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        if !started {
            started = true
            if await start() {
                try? await Task.sleep(for: .seconds(1.5))
                return load()
            }
        }
        state = .failed("dibs's page isn't running on this Mac.")
    }

    func tryAgain() {
        started = false
        load()
    }
}

// The page's messages, without the web view keeping the page's owner alive.
private final class Ear: NSObject, WKScriptMessageHandler {
    weak var page: Page?
    init(_ page: Page) { self.page = page }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == Page.address.host(), message.body as? String == "signin" else { return }
        Task { await page?.signIn() }
    }
}

extension Page: WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
        state = .shown
        Task {
            // Signed out, it's about to load again with a code, which takes the place in the address.
            guard let section = wanted, (try? await web.evaluateJavaScript("document.getElementById('signin').hidden")) as? Bool == true else { return }
            wanted = nil
            go(section)
        }
    }
    func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { Task { await down(error) } }
    func webViewWebContentProcessDidTerminate(_ web: WKWebView) { load() }

    // Only the page itself opens here. Any other address is the browser's.
    func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        if action.shouldPerformDownload { return .download }
        guard let url = action.request.url else { return .cancel }
        if ["blob", "about"].contains(url.scheme) || (url.host() == Self.address.host() && url.port == Self.address.port) { return .allow }
        if action.navigationType == .linkActivated { outside(url) }
        return .cancel
    }

    func webView(_ web: WKWebView, createWebViewWith config: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = action.request.url else { return nil }
        // A file an agent sent, shown in a tab by a browser: saved, and opened from there.
        if url.scheme == "blob" { Task { (await web.startDownload(using: action.request)).delegate = self } } else { outside(url) }
        return nil
    }

    private func outside(_ url: URL) {
        if ["http", "https", "mailto"].contains(url.scheme) { NSWorkspace.shared.open(url) }
    }

    func webView(_ web: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
        let ask = NSAlert()
        ask.messageText = message
        ask.addButton(withTitle: "OK")
        ask.addButton(withTitle: "Cancel")
        return ask.runModal() == .alertFirstButtonReturn
    }

    func webView(_ web: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename name: String) async -> URL? {
        let folder = URL.downloadsDirectory, base = (name as NSString).deletingPathExtension, ext = (name as NSString).pathExtension
        for n in 0..<1000 {
            let file = folder.appending(path: n == 0 ? name : "\(base) \(n + 1)\(ext.isEmpty ? "" : ".\(ext)")")
            if !FileManager.default.fileExists(atPath: file.path) { saved = file; return file }
        }
        return nil
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let saved { NSWorkspace.shared.activateFileViewerSelecting([saved]) }
    }
}

struct PageView: NSViewRepresentable {
    let page: Page
    func makeNSView(context: Context) -> WKWebView { page.web }
    func updateNSView(_ view: WKWebView, context: Context) {}
}
