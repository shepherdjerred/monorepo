import Foundation
import Synchronization
import Testing

@testable import TaskNotesMac

@Suite("macOS Automatic Termination Guard")
struct FacetAutomaticTerminationTests {
    @Test("Balances disable and enable calls for global Quick Add hotkey and non-empty outbox")
    func balancesDisableAndEnableTransitions() {
        let events = Mutex<[String]>([])
        let controller = FacetAutomaticTerminationController(
            disable: { reason in events.withLock { $0.append("disable:\(reason)") } },
            enable: { reason in events.withLock { $0.append("enable:\(reason)") } }
        )

        controller.update(hasGlobalHotkey: true, hasPendingOutbox: false)
        controller.update(hasGlobalHotkey: true, hasPendingOutbox: false)
        controller.update(hasGlobalHotkey: true, hasPendingOutbox: true)
        controller.update(hasGlobalHotkey: false, hasPendingOutbox: true)
        controller.releaseAll()

        #expect(
            events.withLock { $0 } == [
                "disable:\(FacetAutomaticTerminationController.hotkeyReason)",
                "disable:\(FacetAutomaticTerminationController.outboxReason)",
                "enable:\(FacetAutomaticTerminationController.hotkeyReason)",
                "enable:\(FacetAutomaticTerminationController.outboxReason)",
            ]
        )
    }
}
