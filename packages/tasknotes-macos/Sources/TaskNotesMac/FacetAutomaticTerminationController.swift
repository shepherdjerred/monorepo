import Foundation
import Synchronization

/// Balances `ProcessInfo.disableAutomaticTermination` / `enableAutomaticTermination` calls while
/// either the global Quick Add hotkey is active or the offline sync outbox is non-empty.
nonisolated internal final class FacetAutomaticTerminationController: Sendable {
    internal static let hotkeyReason = "Global Quick Add hotkey registered"
    internal static let outboxReason = "Pending offline sync outbox"

    private struct State: Sendable {
        var hotkeyDisabled = false
        var outboxDisabled = false
    }

    private let state = Mutex(State())
    private let disableHandler: @Sendable (String) -> Void
    private let enableHandler: @Sendable (String) -> Void

    internal init(
        disable: @escaping @Sendable (String) -> Void = {
            ProcessInfo.processInfo.disableAutomaticTermination($0)
        },
        enable: @escaping @Sendable (String) -> Void = {
            ProcessInfo.processInfo.enableAutomaticTermination($0)
        }
    ) {
        self.disableHandler = disable
        self.enableHandler = enable
    }

    internal func update(hasGlobalHotkey: Bool, hasPendingOutbox: Bool) {
        let transitions = state.withLock { current -> [(Bool, String)] in
            var actions: [(Bool, String)] = []
            if hasGlobalHotkey != current.hotkeyDisabled {
                current.hotkeyDisabled = hasGlobalHotkey
                actions.append((hasGlobalHotkey, Self.hotkeyReason))
            }
            if hasPendingOutbox != current.outboxDisabled {
                current.outboxDisabled = hasPendingOutbox
                actions.append((hasPendingOutbox, Self.outboxReason))
            }
            return actions
        }
        for (shouldDisable, reason) in transitions {
            if shouldDisable {
                disableHandler(reason)
            } else {
                enableHandler(reason)
            }
        }
    }

    internal func releaseAll() {
        update(hasGlobalHotkey: false, hasPendingOutbox: false)
    }

    deinit {
        releaseAll()
    }
}
