import Foundation
import SwiftUI
import TaskNotesKit

#if os(macOS)
    import AppKit
#else
    import UIKit
#endif

internal struct FacetColorSwatch: Identifiable {
    let name: String
    let label: String
    let color: Color

    var id: String { name }
}

internal enum FacetNativeStyle {
    static let tokens = FacetPresentationTokens.shared
    static let mobileCaptureDiameter: CGFloat = 56
    static let mobileCapturePadding: CGFloat = 20
    static let mobileCaptureClearance: CGFloat = 20
    static let priorityTintOpacity: Double = FacetDesignTokens.priorityTintOpacity

    static var checkboxSize: CGFloat {
        #if os(iOS)
            CGFloat(tokens.mobile.checkboxSize)
        #else
            18
        #endif
    }

    static var mobileListBottomMargin: CGFloat {
        mobileCaptureDiameter + mobileCapturePadding + mobileCaptureClearance
    }

    static func color(_ rgb: FacetDesignTokens.RGBColor) -> Color {
        Color(.sRGB, red: rgb.red, green: rgb.green, blue: rgb.blue, opacity: rgb.alpha)
    }

    static func adaptive(
        light: FacetDesignTokens.RGBColor,
        dark: FacetDesignTokens.RGBColor
    ) -> Color {
        #if os(iOS)
            Color(
                uiColor: UIColor { @Sendable traits in
                    let rgb = traits.userInterfaceStyle == .dark ? dark : light
                    return UIColor(red: rgb.red, green: rgb.green, blue: rgb.blue, alpha: rgb.alpha)
                })
        #else
            Color(
                nsColor: NSColor(name: nil) { @Sendable appearance in
                    let rgb =
                        appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
                    return NSColor(
                        srgbRed: rgb.red, green: rgb.green, blue: rgb.blue, alpha: rgb.alpha)
                })
        #endif
    }

    static var brand: Color {
        adaptive(light: FacetDesignTokens.light.brand, dark: FacetDesignTokens.dark.brand)
    }

    static var actionFill: Color {
        adaptive(
            light: FacetDesignTokens.light.brandAction,
            dark: FacetDesignTokens.dark.brandAction
        )
    }

    static var brandPill: Color {
        adaptive(light: FacetDesignTokens.light.brandPill, dark: FacetDesignTokens.dark.brandPill)
    }

    static var text: Color {
        adaptive(
            light: FacetDesignTokens.light.surfaces.text,
            dark: FacetDesignTokens.dark.surfaces.text
        )
    }

    static var textSecondary: Color {
        adaptive(
            light: FacetDesignTokens.light.surfaces.textSecondary,
            dark: FacetDesignTokens.dark.surfaces.textSecondary
        )
    }

    static var textTertiary: Color {
        adaptive(
            light: FacetDesignTokens.light.surfaces.textTertiary,
            dark: FacetDesignTokens.dark.surfaces.textTertiary
        )
    }

    static var sidebarSurface: Color {
        adaptive(
            light: FacetDesignTokens.light.surfaces.sidebar,
            dark: FacetDesignTokens.dark.surfaces.sidebar
        )
    }

    static var canvasSurface: Color {
        adaptive(
            light: FacetDesignTokens.light.surfaces.canvas,
            dark: FacetDesignTokens.dark.surfaces.canvas
        )
    }

    static var elevatedSurface: Color {
        adaptive(
            light: FacetDesignTokens.light.surfaces.elevated,
            dark: FacetDesignTokens.dark.surfaces.elevated
        )
    }

    static var separator: Color {
        adaptive(
            light: FacetDesignTokens.light.surfaces.separator,
            dark: FacetDesignTokens.dark.surfaces.separator
        )
    }

    static var success: Color {
        adaptive(
            light: FacetDesignTokens.light.semantic.success,
            dark: FacetDesignTokens.dark.semantic.success
        )
    }

    static var warning: Color {
        adaptive(
            light: FacetDesignTokens.light.semantic.warning,
            dark: FacetDesignTokens.dark.semantic.warning
        )
    }

    static var error: Color {
        adaptive(
            light: FacetDesignTokens.light.semantic.error,
            dark: FacetDesignTokens.dark.semantic.error
        )
    }

    static let colorSwatches: [FacetColorSwatch] = FacetDesignTokens.swatches.map { swatch in
        FacetColorSwatch(
            name: swatch.name,
            label: swatch.label,
            color: color(swatch.color)
        )
    }

    static func swatchColor(_ rawName: String?) -> Color {
        guard let rawName, !rawName.isEmpty else {
            return .secondary
        }
        let lower = rawName.lowercased()
        if let match = colorSwatches.first(where: { $0.name == lower }) {
            return match.color
        }
        if let parsed = FacetConfiguredColor(rawName) {
            return Color(
                .sRGB,
                red: parsed.red,
                green: parsed.green,
                blue: parsed.blue,
                opacity: parsed.alpha
            )
        }
        return .secondary
    }

    static func priorityColor(_ priority: Priority) -> Color {
        switch priority {
        case .p1:
            adaptive(
                light: FacetDesignTokens.light.priority.p1,
                dark: FacetDesignTokens.dark.priority.p1
            )
        case .p2:
            adaptive(
                light: FacetDesignTokens.light.priority.p2,
                dark: FacetDesignTokens.dark.priority.p2
            )
        case .p3:
            adaptive(
                light: FacetDesignTokens.light.priority.p3,
                dark: FacetDesignTokens.dark.priority.p3
            )
        case .p4:
            adaptive(
                light: FacetDesignTokens.light.priority.p4,
                dark: FacetDesignTokens.dark.priority.p4
            )
        }
    }

    static func checkboxCheckedColor(for priority: Priority) -> Color {
        priority == .p4 ? brand : priorityColor(priority)
    }

    static func dueDateColor(_ tier: FacetDueDateTier) -> Color {
        adaptive(
            light: tier.color(in: FacetDesignTokens.light),
            dark: tier.color(in: FacetDesignTokens.dark)
        )
    }

    static func dueDateColor(
        for civil: String,
        calendar: ViewerCalendar,
        completed: Bool = false
    ) -> Color {
        dueDateColor(
            FacetDueDateTier.classify(dueCivil: civil, calendar: calendar, completed: completed)
        )
    }

    static func dueBadgeLabel(for civil: String, calendar: ViewerCalendar) -> String {
        if civil == calendar.today { return "Today" }
        if civil == calendar.addingDays(1) { return "Tomorrow" }
        if civil == calendar.addingDays(-1) { return "Yesterday" }
        let zone = calendar.timeZone
        guard let date = ViewerCalendar.date(fromCivil: civil, timeZone: zone) else { return civil }
        let style = Date.FormatStyle(timeZone: zone).month(.abbreviated).day()
        return date.formatted(
            civil.prefix(4) == calendar.today.prefix(4) ? style : style.year())
    }

    static func priorityTitle(_ priority: Priority) -> String {
        switch priority {
        case .p1: "P1"
        case .p2: "P2"
        case .p3: "P3"
        case .p4: "P4"
        }
    }

    static func priorityFullTitle(_ priority: Priority) -> String {
        switch priority {
        case .p1: "Priority 1"
        case .p2: "Priority 2"
        case .p3: "Priority 3"
        case .p4: "Priority 4"
        }
    }
}

/// Strict-concurrency-safe slide+fade transition that degrades to opacity-only under Reduce Motion.
internal struct FacetSlideFadeTransition: Transition {
    let edge: Edge
    let reducedMotion: Bool

    func body(content: Content, phase: TransitionPhase) -> some View {
        content
            .opacity(phase.isIdentity ? 1 : 0)
            .offset(y: reducedMotion ? 0 : verticalOffset(for: phase))
    }

    private func verticalOffset(for phase: TransitionPhase) -> CGFloat {
        guard !phase.isIdentity else { return 0 }
        switch edge {
        case .top: return -8
        case .bottom: return 14
        case .leading, .trailing: return 0
        }
    }
}
