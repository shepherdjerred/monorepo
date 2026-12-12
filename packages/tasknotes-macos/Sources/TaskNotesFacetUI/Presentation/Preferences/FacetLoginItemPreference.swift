#if os(macOS)
    import Foundation
    public import Observation
    import ServiceManagement
    import SwiftUI

    /// Protocol abstracting macOS Login Items registration so unit tests remain deterministic
    /// without mutating system `SMAppService` registrations.
    @MainActor
    public protocol FacetLoginItemControlling: AnyObject {
        var isEnabled: Bool { get }
        func setEnabled(_ enabled: Bool) throws
    }

    /// Production macOS Login Item controller backed by `SMAppService.mainApp`.
    @MainActor
    public final class FacetSystemLoginItemController: FacetLoginItemControlling {
        public init() {}

        public var isEnabled: Bool {
            SMAppService.mainApp.status == .enabled
        }

        public func setEnabled(_ enabled: Bool) throws {
            if enabled {
                try SMAppService.mainApp.register()
            } else {
                try SMAppService.mainApp.unregister()
            }
        }
    }

    /// Observable preference wrapper for the macOS "Launch at Login" Settings toggle.
    @Observable
    @MainActor
    public final class FacetLoginItemPreference {
        public static let shared = FacetLoginItemPreference()

        private let controller: any FacetLoginItemControlling
        public private(set) var isEnabled: Bool
        public private(set) var errorMessage: String?

        public init(controller: any FacetLoginItemControlling = FacetSystemLoginItemController()) {
            self.controller = controller
            self.isEnabled = controller.isEnabled
        }

        public func setEnabled(_ enabled: Bool) {
            do {
                try controller.setEnabled(enabled)
                isEnabled = controller.isEnabled
                errorMessage = nil
            } catch {
                isEnabled = controller.isEnabled
                errorMessage = error.localizedDescription
            }
        }

        public func refresh() {
            isEnabled = controller.isEnabled
        }
    }

    internal struct FacetLaunchAtLoginToggle: View {
        private let preference = FacetLoginItemPreference.shared

        var body: some View {
            Toggle(
                "Launch Facet at login",
                isOn: Binding(
                    get: { preference.isEnabled },
                    set: { preference.setEnabled($0) }
                )
            )
            .accessibilityIdentifier("facet.settings.launchAtLogin")
            if let errorMessage = preference.errorMessage {
                Label(errorMessage, systemImage: "exclamationmark.triangle")
                    .font(.caption)
                    .foregroundStyle(.red)
            }
        }
    }
#endif
