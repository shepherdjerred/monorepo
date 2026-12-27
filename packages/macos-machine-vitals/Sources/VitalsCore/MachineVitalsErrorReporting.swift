public import ErrorsClient
import Foundation

/// First-party Errors client helper for MachineVitals (`hub` / macOS menu-bar utility).
public enum MachineVitalsErrorReporting {
    public static let canonicalDsn =
        "https://2a8abe289fff4fe183bb9c642f9f12fd@logging.sjer.red/40"

    public static func makeClient(
        dsnOverride: String? = nil,
        environment: String = "production",
        release: String? = nil
    ) throws -> ErrorsEnvelopeClient {
        let raw = dsnOverride ?? ErrorsEnvelopeClient.resolveDsn() ?? canonicalDsn
        let parsed = try ParsedErrorsDsn(rawValue: raw)
        return ErrorsEnvelopeClient(
            dsn: parsed,
            service: "macos-machine-vitals",
            environment: environment,
            release: release
        )
    }
}
