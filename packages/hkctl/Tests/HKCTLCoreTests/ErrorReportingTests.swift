import ErrorsClient
import Foundation
import Testing

@testable import HKCTLCore

@Test
func makeClientUsesCanonicalDsnAndHkctlService() throws {
    let client = try HKCTLErrorReporting.makeClient(
        dsnOverride: HKCTLErrorReporting.canonicalDsn,
        environment: "test",
        release: "1.2.3"
    )

    #expect(client.service == "hkctl")
    #expect(client.environment == "test")
    #expect(client.release == "1.2.3")
    #expect(client.dsn.projectId == "40")
    #expect(client.dsn.host == "logging.sjer.red")
}

@Test
func makeClientHonorsDsnOverride() throws {
    let customDsn = "https://0123456789abcdef0123456789abcdef@errors.example.test/99"
    let client = try HKCTLErrorReporting.makeClient(dsnOverride: customDsn)

    #expect(client.dsn.projectId == "99")
    #expect(client.dsn.host == "errors.example.test")
    #expect(client.release == CLI.version)
}

@Test
func makeClientRejectsInvalidDsnOverride() {
    #expect(throws: ErrorsDsnError.self) {
        try HKCTLErrorReporting.makeClient(dsnOverride: "not-a-valid-dsn")
    }
}

@Test
func defaultQueueDirectoryUsesTargetPrivateContainer() {
    let directory = ErrorsReporter.defaultQueueDirectory(
        service: "hkctl",
        component: "mac-catalyst-app"
    )

    #expect(directory.lastPathComponent == "hkctl-mac-catalyst-app")
    #expect(directory.deletingLastPathComponent().lastPathComponent == "ErrorsQueue")
}
