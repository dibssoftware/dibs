import CoreText
import SwiftUI
import UIKit

// The Mac app's palette (app/Dibs/Views/Theme.swift) on a phone: near-white or
// near-black, crisp ink, the logo's red for what needs the person and the deep
// yellow for what's waiting.
enum Palette {
    static let canvas = dynamic(light: 0xF6F6F4, dark: 0x0F0F10)
    static let surface = dynamic(light: 0xFFFFFF, dark: 0x19191B)
    static let sunken = dynamic(light: 0xEEEEEB, dark: 0x252527)
    static let ink = dynamic(light: 0x111113, dark: 0xF4F4F5)
    static let ink2 = dynamic(light: 0x55555B, dark: 0xB4B4BA)
    static let ink3 = dynamic(light: 0x8E8E94, dark: 0x7A7A80)
    static let accent = dynamic(light: 0xE01A10, dark: 0xFF4A3D)
    static let mine = dynamic(light: 0xFFDCD8, dark: 0x4A1410)
    static let working = dynamic(light: 0x00A85A, dark: 0x22D47B)
    static let yellow = Color(uiColor: rgb(0xFFB000))
    // Washes behind a block that needs the person (red) or says the Mac is holding back (yellow).
    static let accentWash = dynamic(light: 0xFCE6E3, dark: 0x2C1412)
    static let yellowWash = dynamic(light: 0xFFF1D1, dark: 0x2B2210)
    static let yellowInk = dynamic(light: 0x7A5200, dark: 0xFFC94D)
    static let hairline = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: 0.1) : UIColor(white: 0, alpha: 0.08) })

    private static func dynamic(light: Int, dark: Int) -> Color {
        Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? rgb(dark) : rgb(light) })
    }

    static func rgb(_ hex: Int) -> UIColor {
        UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

// Schibsted Grotesk, the page's face, from the same file the page serves. Every size
// scales with Dynamic Type from the text style it stands in for.
enum Typeface {
    static let family = "Schibsted Grotesk"

    static let largeTitle = Font.custom(family, size: 32, relativeTo: .largeTitle).weight(.bold)
    static let question = Font.custom(family, size: 22, relativeTo: .title2).weight(.semibold)
    static let title = Font.custom(family, size: 22, relativeTo: .title2)
    static let headline = Font.custom(family, size: 17, relativeTo: .headline).weight(.semibold)
    static let body = Font.custom(family, size: 17, relativeTo: .body)
    static let callout = Font.custom(family, size: 15, relativeTo: .callout)
    static let footnote = Font.custom(family, size: 13, relativeTo: .footnote)
    // Small capitals for labels like ONLY YOU CAN and SUB.
    static let label = Font.custom(family, size: 11, relativeTo: .caption2).weight(.semibold)
    // The place in line, as a deli ticket shows it.
    static let place = Font.custom(family, size: 28, relativeTo: .title).weight(.bold).monospacedDigit()
    static let code = Font.system(.title3, design: .monospaced).weight(.semibold)

    // Once, before the first screen. Without it the system face stands in.
    static func register() {
        guard let url = Bundle.main.url(forResource: "SchibstedGrotesk", withExtension: "woff2") else { return }
        CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        // Screen titles in the page's face and weight, tight as its h1 (letter-spacing -0.03em).
        let bar = UINavigationBar.appearance()
        if let big = face(34, .bold) { bar.largeTitleTextAttributes = [.font: UIFontMetrics(forTextStyle: .largeTitle).scaledFont(for: big), .kern: -1.0] }
        if let small = face(17, .semibold) { bar.titleTextAttributes = [.font: UIFontMetrics(forTextStyle: .headline).scaledFont(for: small)] }
    }

    private static func face(_ size: CGFloat, _ weight: UIFont.Weight) -> UIFont? {
        let d = UIFontDescriptor(fontAttributes: [.family: family, .traits: [UIFontDescriptor.TraitKey.weight: weight]])
        let f = UIFont(descriptor: d, size: size)
        return f.familyName == family ? f : nil
    }
}

// The dibs ticket, from the Mac app: rounded, with a half-circle bitten out of each side
// where the stub tears off. Here the bites sit at `notchY` from the top, so a card can put
// its tear line under content of any height.
struct TicketShape: Shape {
    var corner: CGFloat = 18
    var notch: CGFloat = 8
    var notchY: CGFloat?

    func path(in rect: CGRect) -> Path {
        var p = Path(roundedRect: rect, cornerRadius: corner, style: .continuous)
        guard let y = notchY, y > notch, y < rect.height - notch else { return p }
        p = p.subtracting(Path(ellipseIn: CGRect(x: rect.minX - notch, y: rect.minY + y - notch, width: notch * 2, height: notch * 2)))
        p = p.subtracting(Path(ellipseIn: CGRect(x: rect.maxX - notch, y: rect.minY + y - notch, width: notch * 2, height: notch * 2)))
        return p
    }
}

// The dotted tear line between a ticket's two halves.
struct Perforation: View {
    var body: some View {
        Canvas { context, size in
            let count = max(2, Int(size.width / 8))
            let step = size.width / CGFloat(count)
            for i in 0 ..< count {
                context.fill(Path(ellipseIn: CGRect(x: step * (CGFloat(i) + 0.5) - 1.5, y: 0, width: 3, height: 3)), with: .color(Palette.hairline))
            }
        }
        .frame(height: 3)
        .accessibilityHidden(true)
    }
}

// The mark that says an agent is a subagent, the same SUB the page and the Mac app show.
struct SubMark: View {
    var body: some View {
        Text("SUB")
            .font(Typeface.label)
            .tracking(0.6)
            .foregroundStyle(Palette.ink2)
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).stroke(Palette.ink3.opacity(0.5), lineWidth: 1))
            .fixedSize()
            .accessibilityHidden(true)
    }
}

// An agent's name everywhere on the phone: a main agent (a session) by its name; a subagent
// by its own name, marked SUB, with its session's name after it.
struct AgentName: View {
    @Environment(PhoneStore.self) private var store
    let who: Inbox.Who
    var font: Font = Typeface.footnote.weight(.semibold)
    var color: Color = Palette.ink2

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 5) { parts }
            VStack(alignment: .leading, spacing: 2) { parts }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(who.spoken)
    }

    @ViewBuilder
    private var parts: some View {
        if let title = who.title ?? store.thread(who.to).flatMap(Describe.headline) {
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                Text(title).font(font).foregroundStyle(color).lineLimit(1)
                if who.isSub { SubMark() }
            }
            // A general helper's type says nothing: "subagent of alex-d5" instead.
            Text(who.parent.map { ["general-purpose", "claude"].contains(who.name) ? "subagent of \($0)" : "\(who.name) in \($0)" } ?? who.name)
                .font(Typeface.footnote).foregroundStyle(Palette.ink3).lineLimit(1)
        } else if let parent = who.parent {
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                Text(who.name).font(font).foregroundStyle(color).lineLimit(1)
                SubMark()
            }
            Text("in \(parent)").font(Typeface.footnote).foregroundStyle(Palette.ink3).lineLimit(1)
        } else {
            Text(who.name).font(font).foregroundStyle(color).lineLimit(1)
        }
    }
}

// A line across the top of a screen when something is off: the Mac holding new jobs, or the
// connection. Calm colors; it says what happened and what to do.
struct Banner: View {
    @Environment(\.dynamicTypeSize) private var size
    enum Kind { case hold, trouble }
    let kind: Kind
    let text: String
    var detail: String? = nil
    var retry: (() async -> Void)? = nil

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            // At the accessibility sizes the icon gives its width to the words, and the detail stops
            // at two lines, so the banner never fills the screen above what it's about.
            if !size.isAccessibilitySize {
                Image(systemName: kind == .hold ? "pause.circle.fill" : "wifi.exclamationmark")
                    .foregroundStyle(kind == .hold ? Palette.yellowInk : Palette.ink2)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text(text).font(Typeface.callout.weight(.medium)).foregroundStyle(Palette.ink)
                if let detail { Text(detail).font(Typeface.footnote).foregroundStyle(Palette.ink2).lineLimit(size.isAccessibilitySize ? 2 : nil) }
                if let retry {
                    Button("Try again") { Task { await retry() } }
                        .font(Typeface.footnote.weight(.semibold))
                        .padding(.top, 2)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .background(kind == .hold ? Palette.yellowWash : Palette.sunken, in: .rect(cornerRadius: Look.radius, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

// A row's name and its time side by side, or one under the other at the accessibility text
// sizes, where side by side leaves room for neither.
struct HeadLine<Lead: View, Trail: View>: View {
    @Environment(\.dynamicTypeSize) private var size
    @ViewBuilder var lead: Lead
    @ViewBuilder var trail: Trail

    var body: some View {
        if size.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 2) { lead; trail }
        } else {
            HStack(alignment: .firstTextBaseline) { lead; Spacer(minLength: 8); trail }
        }
    }
}

// MARK: The page's look (web/app.css), so the phone reads as the same dibs

// A card as the page draws one (.card): white on the canvas, one radius, a hairline edge and
// a soft two-layer shadow.
extension View {
    func card(_ fill: Color = Palette.surface, radius: CGFloat = Look.radius) -> some View {
        background(fill, in: .rect(cornerRadius: radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(Palette.hairline, lineWidth: 1))
            .shadow(color: .black.opacity(0.05), radius: 1, y: 1)
            .shadow(color: .black.opacity(0.04), radius: 5, y: 4)
    }

    // The screen behind the cards: the canvas with the page's faint dither.
    func backdrop() -> some View {
        background { Backdrop().ignoresSafeArea() }
    }
}

enum Look {
    // The page's --radius.
    static let radius: CGFloat = 12
}

// The page's backdrop (web/dither.js) held still: three slow waves, ordered-dithered (8x8
// Bayer) onto a 4-point grid, drawn faintly. Still, because a phone's battery is worth more
// than motion behind a list.
struct Backdrop: View {
    @Environment(\.colorScheme) private var scheme
    private static let cell: CGFloat = 4
    private static let bayer: [Double] = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
                                          3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21].map { ($0 + 0.5) / 64 }

    var body: some View {
        // The page's --dither-ink: 17 17 19 at 24/255 in light, 244 244 245 at 20/255 in dark.
        let ink = scheme == .dark ? Color(white: 0.96).opacity(20.0 / 255) : Color(white: 0.07).opacity(24.0 / 255)
        Canvas(rendersAsynchronously: true) { context, size in
            let w = Int(size.width / Self.cell) + 1, h = Int(size.height / Self.cell) + 1
            var dots = Path()
            for y in 0 ..< h {
                for x in 0 ..< w {
                    let fx = Double(x), fy = Double(y)
                    let v = 0.5 * sin(fx * 0.045) * cos(fy * 0.052) + 0.32 * sin((fx + fy) * 0.023)
                        + 0.18 * sin(hypot(fx - Double(w) * 0.7, fy - Double(h) * 0.2) * 0.06)
                    if v * 0.26 + 0.22 > Self.bayer[((y & 7) << 3) + (x & 7)] {
                        dots.addRect(CGRect(x: CGFloat(x) * Self.cell, y: CGFloat(y) * Self.cell, width: Self.cell, height: Self.cell))
                    }
                }
            }
            context.fill(dots, with: .color(ink))
        }
        .background(Palette.canvas)
        .accessibilityHidden(true)
    }
}

// The page's .btn: ink on the sunken well, a pill. `primary` is the one red button that matters.
struct DibsButton: ButtonStyle {
    var primary = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Typeface.callout.weight(.semibold))
            .foregroundStyle(primary ? Color.white : Palette.ink)
            .padding(.horizontal, 15).padding(.vertical, 9)
            .frame(minHeight: 40)
            .background(primary ? Palette.accent : Palette.sunken, in: Capsule())
            .overlay(Capsule().strokeBorder(primary ? .clear : Palette.hairline, lineWidth: 1))
            .opacity(enabled ? 1 : 0.5)
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.09), value: configuration.isPressed)
    }
}

extension ButtonStyle where Self == DibsButton {
    static var dibs: DibsButton { DibsButton() }
    static var dibsPrimary: DibsButton { DibsButton(primary: true) }
}

// The page's .seg: options on the sunken well, the pick in red.
struct PillPicker<T: Hashable>: View {
    @Binding var selection: T
    let options: [(T, String)]

    var body: some View {
        // Equal widths when every title fits; at the largest text sizes, a row that scrolls.
        ViewThatFits(in: .horizontal) {
            row(equal: true)
            ScrollView(.horizontal, showsIndicators: false) { row(equal: false) }
        }
    }

    private func row(equal: Bool) -> some View {
        HStack(spacing: 2) {
            ForEach(options, id: \.0) { value, title in
                let on = value == selection
                Button { withAnimation(.snappy(duration: 0.2)) { selection = value } } label: {
                    Text(title)
                        .font(Typeface.footnote.weight(.semibold))
                        .foregroundStyle(on ? Color.white : Palette.ink2)
                        .lineLimit(1)
                        .fixedSize()
                        .padding(.horizontal, 12)
                        .frame(maxWidth: equal ? .infinity : nil, minHeight: 32)
                        .background { if on { RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Palette.accent).shadow(color: .black.opacity(0.08), radius: 1, y: 1) } }
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(3)
        .background(Palette.sunken, in: .rect(cornerRadius: 11, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Palette.hairline, lineWidth: 1))
    }
}
