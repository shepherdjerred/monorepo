public import ErrorsClient
import Foundation

/// First-party Errors client helper for QuotaBar (`agents` / macOS collector).
public enum QuotaBarErrorReporting {
  public static let canonicalDsn =
    "https://8f7335cd64e1416bbdfdc2ec6fa1b671@logging.sjer.red/30"

  public static func makeClient(
    dsnOverride: String? = nil,
    environment: String = "production",
    release: String? = nil
  ) throws -> ErrorsEnvelopeClient {
    let raw = dsnOverride ?? ErrorsEnvelopeClient.resolveDsn() ?? canonicalDsn
    let parsed = try ParsedErrorsDsn(rawValue: raw)
    return ErrorsEnvelopeClient(
      dsn: parsed,
      service: "macos-ai-subscription-tracker",
      environment: environment,
      release: release
    )
  }
}
