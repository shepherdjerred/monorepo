public import ErrorsClient
public import Foundation
import Synchronization

/// First-party Errors reporting entrypoint for the `hkctl` HomeKit CLI app.
public enum HKCTLErrorReporting {
    public static let canonicalDsn =
        "https://2a8abe289fff4fe183bb9c642f9f12fd@logging.sjer.red/40"

    private static let reporterLock = Mutex<ErrorsReporter?>(nil)

    public static var shared: ErrorsReporter? { reporterLock.withLock { $0 } }

    public static func makeClient(
        dsnOverride: String? = nil,
        environment: String = "production",
        release: String? = nil
    ) throws -> ErrorsEnvelopeClient {
        let dsn = try ParsedErrorsDsn(
            rawValue: dsnOverride ?? ErrorsEnvelopeClient.resolveDsn() ?? canonicalDsn
        )
        let version =
            release
            ?? Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
            ?? CLI.version
        return ErrorsEnvelopeClient(
            dsn: dsn,
            service: "hkctl",
            environment: environment,
            release: version
        )
    }

    /// Starts offline-queued crash and error reporting in the app's private cache container.
    @discardableResult
    public static func start(
        component: String = "mac-catalyst-app",
        dsnOverride: String? = nil,
        environment: String = "production",
        release: String? = nil,
        queueDirectory: URL? = nil
    ) -> ErrorsReporter? {
        if let existing = shared { return existing }
        guard
            let client = try? makeClient(
                dsnOverride: dsnOverride,
                environment: environment,
                release: release
            )
        else { return nil }
        let directory =
            queueDirectory
            ?? ErrorsReporter.defaultQueueDirectory(service: client.service, component: component)
        let reporter = ErrorsReporter(
            client: client,
            component: component,
            queueDirectory: directory
        )
        reporterLock.withLock { $0 = reporter }
        reporter.start()
        return reporter
    }
}
