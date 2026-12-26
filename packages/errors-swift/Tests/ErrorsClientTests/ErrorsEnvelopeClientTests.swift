import Foundation
import Testing

@testable import ErrorsClient

@Suite("ErrorsClient")
struct ErrorsEnvelopeClientTests {
    @Test("parses public logging.sjer.red DSN and builds envelope request")
    func parsesPublicDsn() throws {
        let dsn = try ParsedErrorsDsn(
            rawValue: "https://af299d1967744476b01584b14d811556@logging.sjer.red/10"
        )
        #expect(dsn.envelopeURL?.absoluteString == "https://logging.sjer.red/api/10/envelope/")
        #expect(dsn.host == firstPartyErrorsPublicHost)

        let client = ErrorsEnvelopeClient(
            dsn: dsn,
            service: "tasknotes-macos",
            environment: "production",
            release: "1.0.0"
        )
        let request = try client.makeRequest(operation: "sync.pull", errorType: "TimeoutError")
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "https://logging.sjer.red/api/10/envelope/")
        #expect(
            request.value(forHTTPHeaderField: "Content-Type") == "application/x-sentry-envelope")
        #expect(
            request.value(forHTTPHeaderField: "X-Sentry-Auth")
                == "Sentry sentry_version=7, sentry_key=af299d1967744476b01584b14d811556, sentry_client=tasknotes-macos/1.0.0"
        )
        let bodyText = String(decoding: try #require(request.httpBody), as: UTF8.self)
        #expect(bodyText.contains("{\"type\":\"event\"}\n"))
        #expect(bodyText.contains("tasknotes-macos failure in sync.pull: TimeoutError"))
    }

    @Test("rejects invalid DSNs")
    func rejectsInvalidDsns() {
        #expect(throws: ErrorsDsnError.invalidScheme) {
            _ = try ParsedErrorsDsn(rawValue: "ftp://key@logging.sjer.red/10")
        }
        #expect(throws: ErrorsDsnError.passwordNotAllowed) {
            _ = try ParsedErrorsDsn(rawValue: "https://key:secret@logging.sjer.red/10")
        }
        #expect(throws: ErrorsDsnError.invalidProjectId) {
            _ = try ParsedErrorsDsn(rawValue: "https://key@logging.sjer.red/not-a-num")
        }
        #expect(throws: ErrorsDsnError.queryOrFragmentNotAllowed) {
            _ = try ParsedErrorsDsn(rawValue: "https://key@logging.sjer.red/10?foo=bar")
        }
    }

    @Test("resolves ERRORS_DSN before legacy BUGSINK_DSN")
    func resolvesDsnPrecedence() {
        #expect(
            ErrorsEnvelopeClient.resolveDsn(environment: [
                "ERRORS_DSN": "https://new@logging.sjer.red/10",
                "BUGSINK_DSN": "https://old@logging.sjer.red/10",
            ]) == "https://new@logging.sjer.red/10"
        )
        #expect(
            ErrorsEnvelopeClient.resolveDsn(environment: [
                "BUGSINK_DSN": "https://old@logging.sjer.red/10"
            ]) == "https://old@logging.sjer.red/10"
        )
        #expect(ErrorsEnvelopeClient.resolveDsn(environment: [:]) == nil)
    }
}
