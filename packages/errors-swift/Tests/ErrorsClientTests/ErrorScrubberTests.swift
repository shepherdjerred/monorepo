import Foundation
import Testing

@testable import ErrorsClient

private struct ScrubCases: Decodable {
    struct Text: Decodable {
        let name: String
        let input: String
        let output: String
    }
    struct Keys: Decodable {
        let secret: [String]
        let plain: [String]
    }
    let text: [Text]
    let keys: Keys

    static func shared() throws -> ScrubCases {
        let packages = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let file = packages.appending(path: "bugsink-config/contracts/scrub-cases.json")
        return try JSONDecoder().decode(ScrubCases.self, from: Data(contentsOf: file))
    }
}

@Suite("ErrorScrubber")
struct ErrorScrubberTests {
    @Test("passes the cases every language shares")
    func passesSharedCases() throws {
        let cases = try ScrubCases.shared()
        #expect(!cases.text.isEmpty && !cases.keys.secret.isEmpty && !cases.keys.plain.isEmpty)
        for example in cases.text {
            #expect(ErrorScrubber.scrubText(example.input) == example.output, "\(example.name)")
            #expect(ErrorScrubber.scrubText(example.output) == example.output, "\(example.name)")
        }
        for key in cases.keys.secret { #expect(ErrorScrubber.isSecretKey(key), "\(key)") }
        for key in cases.keys.plain { #expect(!ErrorScrubber.isSecretKey(key), "\(key)") }
    }

    @Test("cuts long text between characters")
    func cutsLongText() {
        let scrubbed = ErrorScrubber.scrubText(String(repeating: "€", count: 5000))
        #expect(scrubbed.hasSuffix("€… [truncated]"))
        #expect(scrubbed.utf8.count < 8300)
    }
}

private enum SyncError: Error {
    case rejected(page: Int, reason: String)
}

private struct WrappedError: CustomNSError {
    let cause: any Error
    var errorUserInfo: [String: Any] {
        [NSUnderlyingErrorKey: cause, NSLocalizedDescriptionKey: "Could not sync notes"]
    }
}

@Suite("Error events")
struct ErrorEventTests {
    @Test("an event keeps the cause chain and loses only credentials")
    func keepsCauseChain() throws {
        let client = ErrorsEnvelopeClient(
            dsn: try ParsedErrorsDsn(rawValue: "https://key@logging.sjer.red/10"),
            service: "tasknotes-app",
            release: "1.2.3"
        )
        let body = try client.buildEnvelope(
            operation: "sync.pull",
            error: WrappedError(cause: SyncError.rejected(page: 7, reason: "token=abc expired")),
            tags: ["requestId": "r-1", "api_key": "abc"]
        )
        let line = try #require(body.split(separator: UInt8(ascii: "\n")).last)
        let event = try #require(try JSONSerialization.jsonObject(with: line) as? [String: Any])
        #expect(event["message"] as? String == "tasknotes-app failure in sync.pull")
        #expect(event["environment"] as? String == "production")
        #expect(event["release"] as? String == "1.2.3")
        let tags = try #require(event["tags"] as? [String: String])
        #expect(tags["requestId"] == "r-1")
        #expect(tags["operation"] == "sync.pull")
        #expect(tags["api_key"] == "[REDACTED]")
        let exception = try #require(event["exception"] as? [String: [[String: String]]])
        let values = try #require(exception["values"])
        #expect(values.count == 2)
        #expect(values[0]["type"]?.contains("SyncError") == true)
        #expect(values[0]["value"] == "rejected(page: 7, reason: \"token=[REDACTED] expired\")")
        #expect(values[1]["type"]?.contains("WrappedError") == true)
        #expect(values[1]["value"]?.hasPrefix("Could not sync notes") == true)
    }

    @Test("a system error keeps its domain, code and description")
    func describesSystemErrors() {
        let cause = NSError(domain: NSPOSIXErrorDomain, code: 61)
        let error = NSError(
            domain: NSURLErrorDomain, code: -1004,
            userInfo: [
                NSLocalizedDescriptionKey: "Could not connect", NSUnderlyingErrorKey: cause,
                "response": "a response body",
            ]
        )
        let causes = ReportedCause.chain(of: error)
        #expect(causes.map(\.type) == [NSPOSIXErrorDomain, NSURLErrorDomain])
        #expect(causes.last?.message == "Could not connect (code -1004)")
    }

    @Test("a failure without an error value carries its scrubbed message")
    func reportsMessages() throws {
        let client = ErrorsEnvelopeClient(
            dsn: try ParsedErrorsDsn(rawValue: "https://key@logging.sjer.red/10"), service: "app"
        )
        let body = try client.buildEnvelope(
            operation: "sync", errorType: "Rejected", message: "page 7: password=hunter2"
        )
        let text = String(bytes: body, encoding: .utf8)
        #expect(
            text?.contains("app failure in sync: Rejected: page 7: password=[REDACTED]") == true)
    }
}
