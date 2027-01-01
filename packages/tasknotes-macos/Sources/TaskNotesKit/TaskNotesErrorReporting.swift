public import ErrorsClient
import Foundation
import Synchronization

/// First-party Errors client configuration for TaskNotes Apple clients (`tasknotes-app`).
public enum TaskNotesErrorReporting {
    public static let canonicalDsn =
        "https://af299d1967744476b01584b14d811556@logging.sjer.red/10"

    private static let activeReporter = Mutex<ErrorsReporter?>(nil)

    public static var shared: ErrorsReporter? {
        activeReporter.withLock { $0 }
    }

    public static func makeClient(
        dsnOverride: String? = nil,
        environment: String = "production",
        release: String? = nil
    ) throws -> ErrorsEnvelopeClient {
        let raw = dsnOverride ?? ErrorsEnvelopeClient.resolveDsn() ?? canonicalDsn
        let parsed = try ParsedErrorsDsn(rawValue: raw)
        let resolvedRelease =
            release
            ?? (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String)
        return ErrorsEnvelopeClient(
            dsn: parsed,
            service: "tasknotes-app",
            environment: environment,
            release: resolvedRelease
        )
    }

    /// Start offline-queued error and Apple crash reporting for a Facet Apple target.
    @discardableResult
    public static func start(
        component: String,
        appGroupIdentifier: String? = nil,
        dsnOverride: String? = nil,
        environment: String = "production",
        release: String? = nil
    ) -> ErrorsReporter? {
        if let existing = activeReporter.withLock({ $0 }) {
            return existing
        }
        let client: ErrorsEnvelopeClient
        do {
            client = try makeClient(
                dsnOverride: dsnOverride,
                environment: environment,
                release: release
            )
        } catch is ErrorsDsnError {
            return nil
        } catch {
            return nil
        }
        let queueDir = ErrorsReporter.defaultQueueDirectory(
            service: client.service,
            component: component,
            appGroupIdentifier: appGroupIdentifier
        )
        let reporter = ErrorsReporter(
            client: client,
            component: component,
            queueDirectory: queueDir
        )
        activeReporter.withLock { $0 = reporter }
        reporter.start()
        return reporter
    }

    /// Fire-and-forget report of a native runtime failure to the active reporter, if started.
    public static func reportFailure(operation: String, error: any Error) {
        guard let reporter = shared else { return }
        let errorType = String(describing: type(of: error))
        let message = error.localizedDescription
        _Concurrency.Task.detached(priority: .utility) {
            await reporter.report(
                operation: operation,
                errorType: errorType,
                message: message
            )
        }
    }
}
