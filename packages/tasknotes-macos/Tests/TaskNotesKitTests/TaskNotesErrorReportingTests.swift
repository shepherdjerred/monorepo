import ErrorsClient
import Foundation
import TaskNotesKit
import Testing

@Suite("TaskNotesErrorReporting")
struct TaskNotesErrorReportingTests {
    @Test("Builds canonical Errors client targeting tasknotes-app project 10")
    func buildsCanonicalClient() throws {
        let client = try TaskNotesErrorReporting.makeClient(
            dsnOverride: TaskNotesErrorReporting.canonicalDsn,
            environment: "production",
            release: "1.2.3"
        )
        #expect(client.service == "tasknotes-app")
        #expect(client.environment == "production")
        #expect(client.release == "1.2.3")
        #expect(client.dsn.host == firstPartyErrorsPublicHost)
        #expect(client.dsn.projectId == "10")

        let request = try client.makeRequest(operation: "sync.pull", errorType: "TimeoutError")
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "https://logging.sjer.red/api/10/envelope/")
        #expect(
            request.value(forHTTPHeaderField: "Content-Type") == "application/x-sentry-envelope"
        )
        #expect(
            request.value(forHTTPHeaderField: "X-Sentry-Auth")?.contains("tasknotes-app/1.2.3")
                == true
        )
    }

    @Test("Scrubs credentials from captured messages")
    func scrubsCredentialsFromEnvelope() throws {
        let client = try TaskNotesErrorReporting.makeClient(
            dsnOverride: "https://testkey@logging.sjer.red/10",
            release: "1.2.3"
        )
        let data = try client.buildEnvelope(
            operation: "native.failure",
            errorType: "AuthError",
            message: "Bearer secret-token-12345 failed"
        )
        let text = try #require(String(bytes: data, encoding: .utf8))
        #expect(!text.contains("secret-token-12345"))
        #expect(text.contains("tasknotes-app"))
    }

    @Test("Rejects invalid DSNs cleanly without crashing startup")
    func rejectsInvalidDsn() {
        #expect(throws: ErrorsDsnError.self) {
            _ = try TaskNotesErrorReporting.makeClient(dsnOverride: "not-a-valid-dsn")
        }
        if TaskNotesErrorReporting.shared == nil {
            #expect(
                TaskNotesErrorReporting.start(
                    component: "unit-test",
                    dsnOverride: "not-a-valid-dsn"
                ) == nil
            )
        }
    }
}
