import SwiftUI
import TaskNotesKit

internal enum FacetWatchStyle {
    static func color(_ rgb: FacetDesignTokens.RGBColor) -> Color {
        Color(.sRGB, red: rgb.red, green: rgb.green, blue: rgb.blue, opacity: rgb.alpha)
    }

    static let brand = color(FacetDesignTokens.dark.brand)
    static let actionFill = color(FacetDesignTokens.dark.brandAction)
    static let brandPill = color(FacetDesignTokens.dark.brandPill)
    static let overdue = color(FacetDesignTokens.dark.dueDate.overdue)
    static let success = color(FacetDesignTokens.dark.semantic.success)
    static let elevatedSurface = color(FacetDesignTokens.dark.surfaces.elevated)

    private static let priorityColors: [String: Color] = [
        "P1": color(FacetDesignTokens.dark.priority.p1),
        "P2": color(FacetDesignTokens.dark.priority.p2),
        "P3": color(FacetDesignTokens.dark.priority.p3),
        "P4": color(FacetDesignTokens.dark.priority.p4),
    ]

    static func priorityColor(_ rawPriority: String) -> Color {
        priorityColors[rawPriority] ?? color(FacetDesignTokens.dark.priority.p4)
    }

    static func priorityColor(_ priority: Priority) -> Color {
        priorityColor(priority.rawValue)
    }
}
