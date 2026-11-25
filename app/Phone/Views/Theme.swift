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
    static let headline = Font.custom(family, size: 17, relativeTo: .headline).weight(.semibold)
    static let body = Font.custom(family, size: 17, relativeTo: .body)
    static let callout = Font.custom(family, size: 15, relativeTo: .callout)
    static let footnote = Font.custom(family, size: 13, relativeTo: .footnote)
    static let code = Font.system(.title3, design: .monospaced).weight(.semibold)

    // Once, before the first screen. Without it the system face stands in.
    static func register() {
        guard let url = Bundle.main.url(forResource: "SchibstedGrotesk", withExtension: "woff2") else { return }
        CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
    }
}
