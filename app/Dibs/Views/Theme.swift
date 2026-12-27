import AppKit
import CoreText
import SwiftUI

// Clean and bright: near-white or near-black, crisp ink, and one vivid red
// for what's running now and what needs the person, with a deep yellow for
// what's waiting and next, the logo's two colors. Surfaces are set apart by
// a hairline and a soft shadow.
enum Palette {
    static let canvas = dynamic(light: 0xF6F6F4, dark: 0x0F0F10)
    static let surface = dynamic(light: 0xFFFFFF, dark: 0x19191B)
    static let sunken = dynamic(light: 0xEEEEEB, dark: 0x252527)
    static let ink = dynamic(light: 0x111113, dark: 0xF4F4F5)
    static let ink2 = dynamic(light: 0x55555B, dark: 0xB4B4BA)
    static let ink3 = dynamic(light: 0x8E8E94, dark: 0x7A7A80)
    static let hairline = Color(nsColor: NSColor(name: nil) { a in
        a.isDark ? NSColor(white: 1, alpha: 0.09) : NSColor(white: 0, alpha: 0.08)
    })
    // The red: fills, bars, the line at now.
    static let accent = Color(nsColor: rgb(0xFF2B1F))
    // The red as text: a touch deeper on white so it reads.
    static let accentInk = dynamic(light: 0xE01A10, dark: 0xFF4A3D)
    static let accentWash = Color(nsColor: NSColor(name: nil) { a in
        rgb(0xFF2B1F).withAlphaComponent(a.isDark ? 0.2 : 0.12)
    })
    // Text on a solid red fill.
    static let onAccent = Color.white
    // Waiting and next: the logo's deep yellow, with ink on it.
    static let yellow = Color(nsColor: rgb(0xFFB000))
    static let onYellow = Color(nsColor: rgb(0x111113))
    // The lit top edge of a well (--sunken-light).
    static let lit = Color(nsColor: NSColor(name: nil) { a in NSColor(white: 1, alpha: a.isDark ? 0.07 : 0.9) })
    private static func dynamic(light: Int, dark: Int) -> Color {
        Color(nsColor: NSColor(name: nil) { $0.isDark ? rgb(dark) : rgb(light) })
    }

    static func rgb(_ hex: Int) -> NSColor {
        NSColor(srgbRed: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
                blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

extension NSAppearance {
    var isDark: Bool { bestMatch(from: [.darkAqua, .aqua]) == .darkAqua }
}

// Schibsted Grotesk, the web page's face, at the page's sizes (web/app.css):
// a 40 point title, 17 point section heads, 14 point rows. The font file is
// web/SchibstedGrotesk.woff2 itself, bundled and registered at launch, so the
// two can never drift apart. It's variable (weight 400 to 900), so .weight()
// at a call site moves along the axis like it would on SF Pro.
enum Typeface {
    static let family = "Schibsted Grotesk"

    static let title = sized(17, .semibold)
    static let headline = sized(14, .semibold)
    static let body = sized(14)
    static let small = sized(12.5)
    static let button = sized(13.5, .semibold)
    static func sized(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        .custom(family, size: size).weight(weight)
    }

    // A CSS weight between SwiftUI's steps (650 for headings, 560 for the
    // rail). Such a font ignores .weight(), so it's only for text that never
    // changes weight.
    static func exact(_ size: CGFloat, _ weight: CGFloat) -> Font {
        let d = CTFontDescriptorCreateWithAttributes([kCTFontFamilyNameAttribute: family,
                                                      kCTFontVariationAttribute: [wght: weight]] as CFDictionary)
        return Font(CTFontCreateWithFontDescriptor(d, size, nil))
    }

    // The variation axis tag 'wght'.
    private static let wght = 0x7767_6874

    // Once, before the first window: the face from the app's own resources.
    static func register() {
        guard let url = Bundle.main.url(forResource: "SchibstedGrotesk", withExtension: "woff2") else { return }
        CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
    }
}

// A 4-point grid.
enum Space {
    static let xs: CGFloat = 4
    static let s: CGFloat = 8
    static let m: CGFloat = 12
    static let l: CGFloat = 16
    static let xl: CGFloat = 24
    static let xxl: CGFloat = 36
}

// The icon's ticket: a rounded rectangle with a half-circle bitten out of
// each side. `stub` is where the perforation runs, as a share of the width.
struct TicketShape: InsettableShape {
    var corner: CGFloat = 9
    var notch: CGFloat = 7
    var inset: CGFloat = 0

    func path(in rect: CGRect) -> Path {
        let r = rect.insetBy(dx: inset, dy: inset)
        var p = Path(roundedRect: r, cornerRadius: corner, style: .continuous)
        let n = notch - inset
        guard n > 0 else { return p }
        p = p.subtracting(Path(ellipseIn: CGRect(x: r.minX - n, y: r.midY - n, width: n * 2, height: n * 2)))
        p = p.subtracting(Path(ellipseIn: CGRect(x: r.maxX - n, y: r.midY - n, width: n * 2, height: n * 2)))
        return p
    }

    func inset(by amount: CGFloat) -> TicketShape {
        var t = self
        t.inset += amount
        return t
    }
}

// Buttons: a red one for the action that matters, a quiet one for the rest.
struct InkButton: ButtonStyle {
    var prominent = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Typeface.button)
            .lineLimit(1)
            .fixedSize()
            .foregroundStyle(prominent ? Palette.onAccent : Palette.ink)
            .padding(.horizontal, 13)
            .padding(.vertical, 7)
            .background(prominent ? Palette.accent : Palette.sunken, in: Capsule())
            // The page's .btn: a well with a hairline and a lit top edge.
            .overlay {
                if !prominent {
                    Capsule().strokeBorder(Palette.hairline.opacity(0.6))
                        .overlay(alignment: .top) { Capsule().fill(Palette.lit).frame(height: 1).padding(.horizontal, 10) }
                }
            }
            .opacity(configuration.isPressed ? 0.8 : 1)
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
            .contentShape(Capsule())
    }
}

extension View {
    // A card: a step lighter than the page, a hairline, a soft shadow. The
    // shadow is the shape's alone, so the card's contents are drawn straight,
    // never through an offscreen shadow layer (cards on Home were seen with
    // their text and buttons upside down).
    func card(_ radius: CGFloat = 12, fill: Color = Palette.surface) -> some View {
        background {
            RoundedRectangle(cornerRadius: radius, style: .continuous)
                .fill(fill)
                .shadow(color: .black.opacity(0.04), radius: 1, y: 1)
        }
        .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(Palette.hairline))
    }

    // Text the person may want to paste elsewhere: Copy on right-click.
    // Not .textSelection, which puts an AppKit text view inside the card:
    // the text and everything under it in a card was seen upside down.
    func copyable(_ text: String) -> some View {
        contextMenu {
            Button("Copy") {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
            }
        }
    }
}

extension View {
    // A text field's box: sunk a step into the card.
    func field() -> some View {
        padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(Palette.sunken, in: .rect(cornerRadius: 10, style: .continuous))
    }
}
