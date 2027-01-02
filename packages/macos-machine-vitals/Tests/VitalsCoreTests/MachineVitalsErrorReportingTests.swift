import ErrorsClient
import Foundation
import Testing

@testable import VitalsCore

@Suite("MachineVitalsErrorReporting")
struct MachineVitalsErrorReportingTests {
    @Test("Builds canonical Errors client targeting hub project 40")
    func buildsCanonicalClient() throws {
        let client = try MachineVitalsErrorReporting.makeClient(
            dsnOverride: MachineVitalsErrorReporting.canonicalDsn,
            environment: "production",
            release: "0.2.0"
        )
        #expect(client.service == "macos-machine-vitals")
        #expect(client.environment == "production")
        #expect(client.release == "0.2.0")
        #expect(client.dsn.host == firstPartyErrorsPublicHost)
        #expect(client.dsn.projectId == "40")

        let request = try client.makeRequest(operation: "collector.mac", errorType: "ParseError")
        #expect(request.httpMethod == "POST")
        #expect(request.url?.absoluteString == "https://logging.sjer.red/api/40/envelope/")
        #expect(
            request.value(forHTTPHeaderField: "Content-Type") == "application/x-sentry-envelope"
        )
        #expect(
            request.value(forHTTPHeaderField: "X-Sentry-Auth")?.contains(
                "macos-machine-vitals/0.2.0"
            ) == true
        )
    }

    @Test("Rejects invalid DSNs cleanly without crashing startup")
    func rejectsInvalidDsn() {
        #expect(throws: ErrorsDsnError.self) {
            _ = try MachineVitalsErrorReporting.makeClient(dsnOverride: "not-a-valid-dsn")
        }
        if MachineVitalsErrorReporting.shared == nil {
            #expect(MachineVitalsErrorReporting.start(dsnOverride: "not-a-valid-dsn") == nil)
        }
    }
}
