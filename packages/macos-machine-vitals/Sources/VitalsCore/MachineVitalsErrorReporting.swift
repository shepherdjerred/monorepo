public import ErrorsClient
import Foundation
import Synchronization

/// First-party Errors client helper for MachineVitals (`hub` / macOS menu-bar utility).
public enum MachineVitalsErrorReporting {
    public static let canonicalDsn =
        "https://2a8abe289fff4fe183bb9c642f9f12fd@logging.sjer.red/40"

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
            service: "macos-machine-vitals",
            environment: environment,
            release: resolvedRelease
        )
    }

    /// Start offline-queued error and crash reporting for Machine Vitals.
    @discardableResult
    public static func start(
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
        let reporter = ErrorsReporter(client: client, component: "macos-app")
        activeReporter.withLock { $0 = reporter }
        reporter.start()
        return reporter
    }
}
