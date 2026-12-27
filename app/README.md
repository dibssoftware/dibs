# dibs for Mac

Your dibs page in a window of its own, plus what only a Mac app can do: what needs you in the menu bar, a notification you can answer in place, and a count on its icon in the Dock.

The window is the page `dibs web` serves (`../web`), so a screen is written once and looks the same here, in a browser and on a phone. The app signs itself in with a one-time code from `dibs pair`. The menu bar and the notifications come from `dibs brief --json`, the same list Home shows. Every button runs a dibs command with `DIBS_OWNER=1`, which dibs believes only from this app.

A signed, notarized download is at https://dibs.cc/mac.

You need macOS 26, Xcode 26 and xcodegen (`brew install xcodegen`), which writes the Xcode project from `project.yml`. With the dibs CLI on your PATH:

```bash
cd app && xcodegen generate
xcodebuild -project Dibs.xcodeproj -scheme dibs -configuration Release -derivedDataPath build build
open build/Build/Products/Release/dibs.app
```

The app lands in `build/Build/Products/Release/dibs.app`. Drag it to /Applications to keep it. Opened from there (or with `open`), its owner buttons work; started by an agent, dibs refuses them, and the alert says to reopen it from Applications. On a machine where other agents build too, wrap the build in `dibs run xcode-build -m "dibs mac app" -- ...`, and run the tests with `DIBS_BUNDLE_SUFFIX=.dev test` in place of `build`.

Swift 6, no dependencies. A source build is signed ad hoc, to run on the Mac that built it. The app isn't sandboxed, since it runs the dibs binary.

```
Dibs/CLI/DibsCLI.swift     finds dibs (PATH, ~/bin, ~/.local/bin) and runs it off the main thread
Dibs/Models/               Codable shapes of dibs's JSON, shared with the iPhone app
Dibs/Store/                the short list of what needs you (every 15s, 3s while the menu is open), notifications, updates
Dibs/Views/PageView.swift  the window: the page, its sign-in, its links and downloads
Dibs/Views/                the menu bar, the app's own settings, and what shows when dibs isn't there
Dibs/Views/Theme.swift     the page's colors, type and spacing, for those
Icons.xcassets             dibs's own icons, for the iPhone app and its widgets: Image(.ticket). Written by icons.mjs, never by hand
DibsTests/                 decoding and alert rules against Fixtures/*.json
```

The icons are drawn in `../icons`, one filled shape on a 1000 by 1000 square each. After adding or changing one, run `node app/icons.mjs` from the repo's root: it writes `Icons.xcassets` and the page's `web/icons.svg`, and `test/icons.test.mjs` fails until you do. In the apps they're symbols, so `.font` sets their size. Apple's own are left for Face ID, the round status dots and the round buttons of a poll with one answer.

Builds for screenshots or testing pass `DIBS_BUNDLE_SUFFIX=.dev` to xcodebuild, which makes the bundle id `cc.dibs.mac.dev`: its own settings, notifications and saved window, so it never changes the installed app.

`DIBS_BIN=/path/to/dibs` points the app at another dibs, such as a checkout or a stand-in that prints fixtures.

`DIBS_PAGE=http://127.0.0.1:7499/` points the window at another page, for a test against a copy of dibs (`dibs web --port 7499` with its own `DIBS_HOME`). It never asks to send notifications then.

## dibs for iPhone

`Phone/` is the iPhone app, from anywhere: Needs you (questions as tickets answered in one tap, with "Only you can" for `--needs-you` ones, then unread notes), Agents (each session with its subagents under it, marked SUB, and a message box for each), and Jobs (running and in line, with boost, pause, resume and stop for a phone that can act, a halt banner, and handoffs). It reaches the Mac through the same end-to-end encrypted relay as app.dibs.cc (docs/relay.md), ported to CryptoKit in `Phone/Relay`. Pair it with `dibs pair --remote --allow-talk` (scan the QR code or type the code); a phone paired without `--allow-talk` can read but not answer or message. Every answer and message asks for Face ID, through a key in the Secure Enclave (`Phone/Relay/TalkSigner.swift`).

```bash
cd app && xcodegen generate
xcodebuild -project Dibs.xcodeproj -scheme dibs-phone -destination 'generic/platform=iOS Simulator' build
```

`PhoneTests/` checks the port against bytes the page and the Mac made for each other: `node app/PhoneTests/make-vectors.mjs app/PhoneTests/Fixtures/vectors.json` runs web/transport.js against src/relay.mjs with the page's randomness fixed and writes them. In the Simulator the talking key is a software key, since there's no Secure Enclave. Notifications come sealed by the Mac for this phone alone (docs/relay.md, "Notifications"): `Notify/` is the extension that opens them, `Phone/Store/Push.swift` signs up with each Mac, and `node app/PhoneTests/make-push-vectors.mjs app/PhoneTests/Fixtures/push-vectors.json` writes boxes from the Mac's own code for the tests to open. Opening a thread marks it read on the Mac too (POST `/api/read`, no Face ID) when the phone may act.

Debug builds launched with `DIBS_DEMO=busy|calm|offline|look|act|pair` (and `DIBS_DEMO_OPEN=agents|jobs|thread:<to>|question:<id>`, `DIBS_DEMO_DARK=1`) show made-up agents from `Phone/Store/Demo.swift` and send nothing; `Phone/screenshots/` holds each screen in light and dark, at the default and the largest text size, taken that way (not shipped in the app).
