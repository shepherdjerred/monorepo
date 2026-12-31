import Foundation
import Synchronization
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
        let expectedAuth =
            "Sentry sentry_version=7, sentry_key=af299d1967744476b01584b14d811556, "
            + "sentry_client=tasknotes-macos/1.0.0"
        #expect(request.value(forHTTPHeaderField: "X-Sentry-Auth") == expectedAuth)
        let body = try #require(request.httpBody)
        let bodyText = try #require(String(bytes: body, encoding: .utf8))
        #expect(bodyText.contains("{\"type\":\"event\"}\n"))
        #expect(bodyText.contains("tasknotes-macos failure in sync.pull: TimeoutError"))
    }

    @Test("preserves explicit DSN port in envelope URL and envelope dsn header")
    func preservesExplicitDsnPort() throws {
        let rawDsn = "http://af299d1967744476b01584b14d811556@127.0.0.1:8443/10"
        let dsn = try ParsedErrorsDsn(rawValue: rawDsn)
        #expect(dsn.port == 8443)
        #expect(dsn.envelopeURL?.absoluteString == "http://127.0.0.1:8443/api/10/envelope/")

        let client = ErrorsEnvelopeClient(dsn: dsn, service: "tasknotes-macos")
        let request = try client.makeRequest(operation: "sync.pull", errorType: "TimeoutError")
        #expect(request.url?.absoluteString == "http://127.0.0.1:8443/api/10/envelope/")

        let body = try #require(request.httpBody)
        let bodyText = try #require(String(bytes: body, encoding: .utf8))
        let headerLine = try #require(bodyText.split(separator: "\n", maxSplits: 1).first)
        #expect(String(headerLine) == "{\"dsn\":\"\(rawDsn)\"}")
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

    @Test("queues events while offline and flushes them on next launch")
    func queuesOfflineAndFlushesOnNextLaunch() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("errors-swift-queue-\(UUID().uuidString)", isDirectory: true)
        defer {
            do {
                try FileManager.default.removeItem(at: dir)
            } catch {
                // Best-effort temporary directory cleanup.
            }
        }

        let dsn = try ParsedErrorsDsn(
            rawValue: "https://af299d1967744476b01584b14d811556@logging.sjer.red/10"
        )
        let client = ErrorsEnvelopeClient(dsn: dsn, service: "tasknotes-app", release: "2.0.0")
        let queue = ErrorsOfflineQueue(directory: dir)

        let deliveredWhileOffline = await client.reportOrQueue(
            operation: "sync.push",
            errorType: "URLError.notConnectedToInternet",
            queue: queue,
            transport: { _ in throw URLError(.notConnectedToInternet) }
        )
        #expect(!deliveredWhileOffline)
        #expect(await queue.pendingCount() == 1)

        // Simulate a crash persisted synchronously before exit.
        let crashEnvelope = try client.buildEnvelope(
            operation: "apple.uncaught_exception",
            errorType: "NSInvalidArgumentException",
            level: "fatal"
        )
        ErrorsOfflineQueue.enqueueSynchronously(envelopeData: crashEnvelope, directory: dir)
        #expect(await queue.pendingCount() == 2)

        // Next launch flushes both queued envelopes when network returns.
        let sentBodies = Mutex<[String]>([])
        let flushed = await queue.flush(client: client) { request in
            let body = String(bytes: request.httpBody ?? Data(), encoding: .utf8) ?? ""
            sentBodies.withLock { $0.append(body) }
            return 200
        }
        #expect(flushed == 2)
        #expect(await queue.pendingCount() == 0)
        let bodies = sentBodies.withLock { $0 }
        #expect(bodies.contains { $0.contains("URLError.notConnectedToInternet") })
        #expect(bodies.contains { $0.contains("NSInvalidArgumentException") })
    }
}
