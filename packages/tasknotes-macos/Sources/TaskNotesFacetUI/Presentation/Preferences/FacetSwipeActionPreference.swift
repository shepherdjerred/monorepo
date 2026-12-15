public import Foundation
public import Observation
import SwiftUI

/// Configurable gesture actions for iOS task row leading and trailing swipes.
public enum FacetSwipeAction: String, CaseIterable, Codable, Sendable, Equatable, Identifiable {
    case complete
    case schedule
    case priority
    case delete
    case none

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .complete: "Complete"
        case .schedule: "Schedule"
        case .priority: "Priority"
        case .delete: "Delete"
        case .none: "None"
        }
    }

    public var systemImage: String {
        switch self {
        case .complete: "checkmark"
        case .schedule: "calendar"
        case .priority: "flag"
        case .delete: "trash"
        case .none: "nosign"
        }
    }
}

/// Device-local preference controlling task row leading (swipe right) and trailing (swipe left)
/// swipe actions on iOS. Defaults preserve Complete (leading) and Schedule (trailing).
@Observable
@MainActor
public final class FacetSwipeActionPreference {
    public static let shared = FacetSwipeActionPreference()
    public static let leadingKey = "Facet.swipeAction.leading"
    public static let trailingKey = "Facet.swipeAction.trailing"

    private let defaults: UserDefaults
    public private(set) var leading: FacetSwipeAction
    public private(set) var trailing: FacetSwipeAction
    public private(set) var error: String?

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        let leadingResult = Self.readAction(
            forKey: Self.leadingKey,
            defaultAction: .complete,
            defaults: defaults
        )
        let trailingResult = Self.readAction(
            forKey: Self.trailingKey,
            defaultAction: .schedule,
            defaults: defaults
        )
        self.leading = leadingResult.action
        self.trailing = trailingResult.action
        self.error = leadingResult.error ?? trailingResult.error
    }

    public func setLeading(_ action: FacetSwipeAction) {
        defaults.set(action.rawValue, forKey: Self.leadingKey)
        leading = action
        error = nil
    }

    public func setTrailing(_ action: FacetSwipeAction) {
        defaults.set(action.rawValue, forKey: Self.trailingKey)
        trailing = action
        error = nil
    }

    private static func readAction(
        forKey key: String,
        defaultAction: FacetSwipeAction,
        defaults: UserDefaults
    ) -> (action: FacetSwipeAction, error: String?) {
        guard defaults.object(forKey: key) != nil else {
            return (defaultAction, nil)
        }
        guard let raw = defaults.string(forKey: key),
            let parsed = FacetSwipeAction(rawValue: raw)
        else {
            return (
                defaultAction,
                "Saved swipe action was invalid. Choose an action to replace it."
            )
        }
        return (parsed, nil)
    }
}

#if os(iOS)
    internal struct FacetSwipeActionSettings: View {
        private let preference = FacetSwipeActionPreference.shared

        var body: some View {
            Picker(
                "Swipe Right",
                selection: Binding(
                    get: { preference.leading },
                    set: { preference.setLeading($0) }
                )
            ) {
                ForEach(FacetSwipeAction.allCases) { action in
                    Label(action.title, systemImage: action.systemImage).tag(action)
                }
            }
            .accessibilityIdentifier("facet.settings.swipeLeading")

            Picker(
                "Swipe Left",
                selection: Binding(
                    get: { preference.trailing },
                    set: { preference.setTrailing($0) }
                )
            ) {
                ForEach(FacetSwipeAction.allCases) { action in
                    Label(action.title, systemImage: action.systemImage).tag(action)
                }
            }
            .accessibilityIdentifier("facet.settings.swipeTrailing")

            if let error = preference.error {
                Label(error, systemImage: "exclamationmark.triangle")
                    .font(.caption)
                    .foregroundStyle(.red)
            }
        }
    }
#endif
