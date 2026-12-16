public import ErrorsClient
import Foundation

/// First-party Errors client configuration for TaskNotes Apple clients (`tasknotes-app`).
public enum TaskNotesErrorReporting {
    public static let canonicalDsn =
        "https://af299d1967744476b01584b14d811556@logging.sjer.red/10"

    public static func makeClient(
        dsnOverride: String? = nil,
        environment: String = "production",
        release: String? = nil
    ) throws -> ErrorsEnvelopeClient {
        let raw = dsnOverride ?? ErrorsEnvelopeClient.resolveDsn() ?? canonicalDsn
        let parsed = try ParsedErrorsDsn(rawValue: raw)
        return ErrorsEnvelopeClient(
            dsn: parsed,
            service: "tasknotes-app",
            environment: environment,
            release: release
        )
    }
}
