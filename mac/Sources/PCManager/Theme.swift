// Built by Hari - MIT License
// Hari Signature style as Swift tokens (from design/hari-signature-starter.html): Shore blue / Dusk indigo,
// soft haze background, Excel-style grid on chart cards and tables, soft glow on accents.
// Font: system font for now; bundle Inter (OFL) later if wanted.

import SwiftUI
import AppKit

extension NSColor {
    convenience init(hex: UInt32, alpha: CGFloat = 1) {
        self.init(srgbRed: CGFloat((hex >> 16) & 0xff) / 255,
                  green: CGFloat((hex >> 8) & 0xff) / 255,
                  blue: CGFloat(hex & 0xff) / 255,
                  alpha: alpha)
    }
}

extension Color {
    init(hex: UInt32, opacity: Double = 1) {
        self.init(.sRGB,
                  red: Double((hex >> 16) & 0xff) / 255,
                  green: Double((hex >> 8) & 0xff) / 255,
                  blue: Double(hex & 0xff) / 255,
                  opacity: opacity)
    }
}

enum Theme {
    static let radius: CGFloat = 10
    static let buttonRadius: CGFloat = 8
    static let pad: CGFloat = 14
    static let gap: CGFloat = 12
    static let gridSpacing: CGFloat = 26

    /// A colour that follows the (possibly overridden) app appearance.
    static func dynamic(light: UInt32, dark: UInt32) -> Color {
        let ns = NSColor(name: nil, dynamicProvider: { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            return NSColor(hex: isDark ? dark : light)
        })
        return Color(nsColor: ns)
    }

    static let background = dynamic(light: 0xeef1fb, dark: 0x181c3c)
    static let surface = dynamic(light: 0xffffff, dark: 0x20254b)
    static let surface2 = dynamic(light: 0xe1e6f7, dark: 0x292f5c)
    static let border = dynamic(light: 0xc9d1ee, dark: 0x363d70)
    static let text = dynamic(light: 0x141a3a, dark: 0xeceefb)
    static let muted = dynamic(light: 0x565f8a, dark: 0xa5aace)
    static let accent = dynamic(light: 0x4257b3, dark: 0x86b4e8)
    static let accent2 = dynamic(light: 0xb3593a, dark: 0xe39a78)
    static let onAccent = dynamic(light: 0xffffff, dark: 0x06182a)
    static let up = dynamic(light: 0x16915a, dark: 0x4fd08a)
    static let down = dynamic(light: 0xd5433a, dark: 0xff7b6e)

    static func title(_ size: CGFloat = 22) -> Font { .system(size: size, weight: .bold) }
    static let number: Font = .system(size: 22, weight: .bold).monospacedDigit()
    static let label: Font = .system(size: 12)
    static let body: Font = .system(size: 13)
}

/// Soft two-spot haze behind everything.
struct HazeBackground: View {
    var body: some View {
        ZStack {
            Theme.background
            RadialGradient(colors: [Color(hex: 0x4b5daa, opacity: 0.34), .clear],
                           center: .topTrailing, startRadius: 0, endRadius: 560)
            RadialGradient(colors: [Theme.accent.opacity(0.26), .clear],
                           center: .bottomLeading, startRadius: 0, endRadius: 480)
        }
        .ignoresSafeArea()
    }
}

struct GlowModifier: ViewModifier {
    @Environment(\.colorScheme) private var scheme
    func body(content: Content) -> some View {
        content.shadow(color: Theme.accent.opacity(0.5), radius: scheme == .dark ? 9 : 4)
    }
}

/// Excel-style grid, used on chart cards and tables only.
struct SheetGrid: View {
    var body: some View {
        Canvas { context, size in
            var path = Path()
            var x: CGFloat = 0
            while x <= size.width {
                path.move(to: CGPoint(x: x, y: 0))
                path.addLine(to: CGPoint(x: x, y: size.height))
                x += Theme.gridSpacing
            }
            var y: CGFloat = 0
            while y <= size.height {
                path.move(to: CGPoint(x: 0, y: y))
                path.addLine(to: CGPoint(x: size.width, y: y))
                y += Theme.gridSpacing
            }
            context.stroke(path, with: .color(Theme.accent.opacity(0.11)), lineWidth: 1)
        }
        .allowsHitTesting(false)
    }
}

extension View {
    /// Surface card: padding, surface fill, hairline border, rounded corners.
    func card(grid: Bool = false, padding: CGFloat = Theme.pad) -> some View {
        self
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                ZStack {
                    Theme.surface
                    if grid { SheetGrid() }
                }
            )
            .clipShape(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).stroke(Theme.border, lineWidth: 1))
    }

    func glow() -> some View { modifier(GlowModifier()) }
}

struct HariPrimaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13, weight: .semibold))
            .foregroundColor(Theme.onAccent)
            .padding(.horizontal, 13)
            .padding(.vertical, 7)
            .background(Theme.accent.opacity(configuration.isPressed ? 0.8 : 1))
            .clipShape(RoundedRectangle(cornerRadius: Theme.buttonRadius, style: .continuous))
            .glow()
    }
}

struct HariGhostButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13, weight: .semibold))
            .foregroundColor(Theme.text)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(configuration.isPressed ? Theme.surface2 : Color.clear)
            .overlay(RoundedRectangle(cornerRadius: Theme.buttonRadius, style: .continuous).stroke(Theme.border, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: Theme.buttonRadius, style: .continuous))
    }
}

struct PageHeader: View {
    let title: String
    let subtitle: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(Theme.title()).foregroundColor(Theme.text)
            if let subtitle = subtitle {
                Text(subtitle).font(Theme.label).foregroundColor(Theme.muted)
            }
        }
    }
}

struct Pill: View {
    let text: String
    var good: Bool = true
    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .semibold))
            .foregroundColor(good ? Theme.up : Theme.text)
            .padding(.horizontal, 8)
            .padding(.vertical, 1)
            .background((good ? Theme.up : Theme.accent2).opacity(0.18))
            .clipShape(Capsule())
    }
}
