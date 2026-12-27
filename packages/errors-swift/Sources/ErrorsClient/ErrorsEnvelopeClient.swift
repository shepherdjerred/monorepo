public import Foundation
import Synchronization

#if canImport(MetricKit) && !os(watchOS)
    import MetricKit
#endif

/// Canonical public ingest host for first-party Errors.
public let firstPartyErrorsPublicHost = "logging.sjer.red"

/// Errors produced when parsing a Sentry-compatible Errors DSN.
public enum ErrorsDsnError: Error, Equatable, Sendable {
    case invalidFormat, invalidScheme, missingPublicKey, passwordNotAllowed, invalidProjectId
    case queryOrFragmentNotAllowed
}

/// Validated components of a Sentry-compatible Errors DSN.
public struct ParsedErrorsDsn: Equatable, Sendable {
    public let scheme: String
    public let publicKey: String
    public let host: String
    public let port: Int?
    public let projectId: String

    public init(rawValue: String) throws(ErrorsDsnError) {
        let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let components = URLComponents(string: trimmed) else { throw .invalidFormat }
        guard let scheme = components.scheme, scheme == "http" || scheme == "https" else {
            throw .invalidScheme
        }
        if components.query != nil || components.fragment != nil {
            throw .queryOrFragmentNotAllowed
        }
        guard let user = components.user, !user.isEmpty else { throw .missingPublicKey }
        if components.password != nil { throw .passwordNotAllowed }
        guard let host = components.host, !host.isEmpty else { throw .invalidFormat }
        let project = components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !project.isEmpty, project.allSatisfy(\.isASCII), project.allSatisfy(\.isNumber) else {
            throw .invalidProjectId
        }
        self.scheme = scheme
        self.publicKey = user
        self.host = host
        self.port = components.port
        self.projectId = project
    }

    /// Envelope ingest endpoint (`/api/<projectId>/envelope/`).
    public var envelopeURL: URL? {
        var components = URLComponents()
        components.scheme = scheme
        components.host = host
        components.port = port
        components.path = "/api/\(projectId)/envelope/"
        return components.url
    }

    /// `X-Sentry-Auth` header value for HTTP envelope submission.
    public func sentryAuthHeader(clientName: String) -> String {
        "Sentry sentry_version=7, sentry_key=\(publicKey), sentry_client=\(clientName)"
    }
}

/// Async transport returning the HTTP status code for a prepared envelope request.
public typealias ErrorsEnvelopeTransport = @Sendable (URLRequest) async throws -> Int

/// Default `URLSession`-backed envelope transport.
public func urlSessionEnvelopeTransport(session: URLSession = .shared) -> ErrorsEnvelopeTransport {
    { request in
        let (_, response) = try await session.data(for: request)
        return (response as? HTTPURLResponse)?.statusCode ?? 0
    }
}

/// Lightweight, privacy-safe first-party Errors reporter speaking the Sentry
/// envelope protocol to `https://logging.sjer.red`.
public struct ErrorsEnvelopeClient: Sendable {
    public let dsn: ParsedErrorsDsn
    public let service: String
    public let environment: String
    public let release: String?

    public init(
        dsn: ParsedErrorsDsn,
        service: String,
        environment: String = "production",
        release: String? = nil
    ) {
        self.dsn = dsn
        self.service = service
        self.environment = environment
        self.release = release
    }

    /// Resolve a DSN from canonical `ERRORS_DSN` first, falling back to `BUGSINK_DSN`.
    public static func resolveDsn(
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) -> String? {
        for key in ["ERRORS_DSN", "BUGSINK_DSN"] {
            if let value = environment[key]?.trimmingCharacters(in: .whitespacesAndNewlines),
                !value.isEmpty
            {
                return value
            }
        }
        return nil
    }

    public func buildEnvelope(
        operation: String,
        errorType: String,
        level: String = "error",
        message: String? = nil,
        tags: [String: String] = [:]
    ) throws -> Data {
        var mergedTags: [String: String] = [
            "service": service, "operation": operation, "error_type": errorType,
        ]
        for (key, value) in tags { mergedTags[key] = value }
        var payload: [String: Any] = [
            "event_id": UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased(),
            "level": level,
            "platform": "cocoa",
            "environment": environment,
            "logger": service,
            "message": message ?? "\(service) failure in \(operation): \(errorType)",
            "tags": mergedTags,
        ]
        if let release, !release.isEmpty { payload["release"] = release }
        let eventJson = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
        let header =
            "{\"dsn\":\"\(dsn.scheme)://\(dsn.publicKey)@\(dsn.host)/\(dsn.projectId)\"}\n{\"type\":\"event\"}\n"
        var envelope = Data(header.utf8)
        envelope.append(eventJson)
        return envelope
    }

    public func makeRequest(envelopeData: Data) throws -> URLRequest {
        guard let url = dsn.envelopeURL else { throw ErrorsDsnError.invalidFormat }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 5
        request.setValue("application/x-sentry-envelope", forHTTPHeaderField: "Content-Type")
        request.setValue(
            dsn.sentryAuthHeader(clientName: "\(service)/\(release ?? "dev")"),
            forHTTPHeaderField: "X-Sentry-Auth"
        )
        request.httpBody = envelopeData
        return request
    }

    public func makeRequest(
        operation: String,
        errorType: String,
        level: String = "error",
        message: String? = nil,
        tags: [String: String] = [:]
    ) throws -> URLRequest {
        let data = try buildEnvelope(
            operation: operation, errorType: errorType, level: level, message: message, tags: tags
        )
        return try makeRequest(envelopeData: data)
    }

    public func report(
        operation: String,
        errorType: String,
        level: String = "error",
        session: URLSession = .shared
    ) async {
        guard
            let request = try? makeRequest(operation: operation, errorType: errorType, level: level)
        else { return }
        _ = try? await session.data(for: request)
    }

    /// Attempt immediate delivery and persist to `queue` if offline or ingest returns 5xx.
    @discardableResult
    public func reportOrQueue(
        operation: String,
        errorType: String,
        level: String = "error",
        message: String? = nil,
        tags: [String: String] = [:],
        queue: ErrorsOfflineQueue,
        transport: @escaping ErrorsEnvelopeTransport = urlSessionEnvelopeTransport()
    ) async -> Bool {
        guard
            let envelope = try? buildEnvelope(
                operation: operation, errorType: errorType, level: level, message: message,
                tags: tags
            ),
            let request = try? makeRequest(envelopeData: envelope)
        else { return false }
        do {
            let status = try await transport(request)
            if (200..<300).contains(status) { return true }
            if status == 0 || status == 429 || status >= 500 {
                await queue.enqueue(envelopeData: envelope)
            }
            return false
        } catch {
            await queue.enqueue(envelopeData: envelope)
            return false
        }
    }
}

/// Bounded, disk-backed queue for Sentry envelopes captured while offline or
/// immediately before a crash, flushed on the next launch.
public actor ErrorsOfflineQueue {
    public static let defaultMaxQueuedEvents = 50
    public let directory: URL
    public let maxQueuedEvents: Int

    public init(directory: URL, maxQueuedEvents: Int = defaultMaxQueuedEvents) {
        self.directory = directory
        self.maxQueuedEvents = max(1, maxQueuedEvents)
    }

    public static func enqueueSynchronously(
        envelopeData: Data,
        directory: URL,
        maxQueuedEvents: Int = defaultMaxQueuedEvents
    ) {
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let stamp = String(format: "%016llu", UInt64(Date().timeIntervalSince1970 * 1000))
        let fileURL = directory.appendingPathComponent(
            "\(stamp)-\(UUID().uuidString.lowercased()).envelope"
        )
        try? envelopeData.write(to: fileURL, options: [.atomic])
        trimOverflow(in: directory, maxQueuedEvents: max(1, maxQueuedEvents))
    }

    public func enqueue(envelopeData: Data) {
        Self.enqueueSynchronously(
            envelopeData: envelopeData, directory: directory, maxQueuedEvents: maxQueuedEvents
        )
    }

    public func pendingCount() -> Int { Self.sortedEnvelopeFiles(in: directory).count }

    @discardableResult
    public func flush(
        client: ErrorsEnvelopeClient,
        transport: @escaping ErrorsEnvelopeTransport = urlSessionEnvelopeTransport()
    ) async -> Int {
        var delivered = 0
        for fileURL in Self.sortedEnvelopeFiles(in: directory) {
            guard let data = try? Data(contentsOf: fileURL),
                let request = try? client.makeRequest(envelopeData: data)
            else {
                try? FileManager.default.removeItem(at: fileURL)
                continue
            }
            do {
                let status = try await transport(request)
                if (200..<300).contains(status) {
                    delivered += 1
                    try? FileManager.default.removeItem(at: fileURL)
                } else if (400..<500).contains(status), status != 429 {
                    try? FileManager.default.removeItem(at: fileURL)
                } else {
                    break
                }
            } catch {
                break
            }
        }
        return delivered
    }

    private static func sortedEnvelopeFiles(in directory: URL) -> [URL] {
        guard
            let items = try? FileManager.default.contentsOfDirectory(
                at: directory, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]
            )
        else { return [] }
        return items.filter { $0.pathExtension == "envelope" }.sorted {
            $0.lastPathComponent < $1.lastPathComponent
        }
    }

    private static func trimOverflow(in directory: URL, maxQueuedEvents: Int) {
        let files = sortedEnvelopeFiles(in: directory)
        guard files.count > maxQueuedEvents else { return }
        for fileURL in files.prefix(files.count - maxQueuedEvents) {
            try? FileManager.default.removeItem(at: fileURL)
        }
    }
}

private struct UncaughtHandlerContext: Sendable {
    let client: ErrorsEnvelopeClient
    let queueDirectory: URL
    let component: String
}

private let activeUncaughtContext = Mutex<UncaughtHandlerContext?>(nil)

#if os(macOS) || os(iOS)
    private func handleUncaughtNSException(_ exception: NSException) {
        guard let context = activeUncaughtContext.withLock({ $0 }) else { return }
        let typeName = exception.name.rawValue
        if let data = try? context.client.buildEnvelope(
            operation: "apple.uncaught_exception",
            errorType: typeName,
            level: "fatal",
            message:
                "\(context.client.service) uncaught exception (\(context.component)): \(typeName)",
            tags: ["component": context.component, "crash_source": "nsexception"]
        ) {
            ErrorsOfflineQueue.enqueueSynchronously(
                envelopeData: data, directory: context.queueDirectory)
        }
    }
#endif

#if canImport(MetricKit) && !os(watchOS)
    private final class MetricKitCrashSubscriber: NSObject, MXMetricManagerSubscriber, Sendable {
        private let client: ErrorsEnvelopeClient
        private let queue: ErrorsOfflineQueue
        private let component: String

        init(client: ErrorsEnvelopeClient, queue: ErrorsOfflineQueue, component: String) {
            self.client = client
            self.queue = queue
            self.component = component
            super.init()
        }

        func didReceive(_ payloads: [MXDiagnosticPayload]) {
            for crash in payloads.compactMap(\.crashDiagnostics).joined() {
                let exceptionType = crash.exceptionType?.stringValue ?? "unknown"
                let signal = crash.signal?.stringValue ?? "unknown"
                let appVersion = crash.applicationVersion
                let message =
                    "\(client.service) Apple crash report (\(component), v\(appVersion)): exception=\(exceptionType) signal=\(signal)"
                Task {
                    await client.reportOrQueue(
                        operation: "apple.crash_report",
                        errorType: "MXCrashDiagnostic(\(exceptionType)/\(signal))",
                        level: "fatal",
                        message: message,
                        tags: [
                            "component": component, "crash_source": "metrickit",
                            "app_version": appVersion,
                        ],
                        queue: queue
                    )
                }
            }
        }
    }
#endif

/// Native Apple app error reporter: manages offline queueing, flushes prior
/// crash/offline reports on launch, and subscribes to Apple crash diagnostics.
public final class ErrorsReporter: Sendable {
    public let client: ErrorsEnvelopeClient
    public let queue: ErrorsOfflineQueue
    public let component: String
    private let started = Mutex(false)
    #if canImport(MetricKit) && !os(watchOS)
        private let metricKitSubscriber: MetricKitCrashSubscriber
    #endif

    public init(client: ErrorsEnvelopeClient, component: String, queueDirectory: URL? = nil) {
        let dir =
            queueDirectory
            ?? Self.defaultQueueDirectory(service: client.service, component: component)
        self.client = client
        self.component = component
        self.queue = ErrorsOfflineQueue(directory: dir)
        #if canImport(MetricKit) && !os(watchOS)
            self.metricKitSubscriber = MetricKitCrashSubscriber(
                client: client, queue: self.queue, component: component
            )
        #endif
    }

    public static func defaultQueueDirectory(
        service: String,
        component: String,
        appGroupIdentifier: String? = nil
    ) -> URL {
        let fm = FileManager.default
        let base: URL
        if let appGroupIdentifier,
            let groupURL = fm.containerURL(
                forSecurityApplicationGroupIdentifier: appGroupIdentifier)
        {
            base = groupURL.appendingPathComponent("Library/Caches", isDirectory: true)
        } else {
            base =
                fm.urls(for: .cachesDirectory, in: .userDomainMask).first ?? fm.temporaryDirectory
        }
        return
            base
            .appendingPathComponent("ErrorsQueue", isDirectory: true)
            .appendingPathComponent("\(service)-\(component)", isDirectory: true)
    }

    public func start(
        transport: @escaping ErrorsEnvelopeTransport = urlSessionEnvelopeTransport()
    ) {
        let shouldStart = started.withLock { isStarted -> Bool in
            if isStarted { return false }
            isStarted = true
            return true
        }
        guard shouldStart else { return }

        activeUncaughtContext.withLock {
            $0 = UncaughtHandlerContext(
                client: client, queueDirectory: queue.directory, component: component
            )
        }
        #if os(macOS) || os(iOS)
            NSSetUncaughtExceptionHandler(handleUncaughtNSException)
        #endif
        #if canImport(MetricKit) && !os(watchOS)
            MXMetricManager.shared.add(metricKitSubscriber)
        #endif
        let queue = self.queue
        let client = self.client
        Task.detached(priority: .utility) {
            _ = await queue.flush(client: client, transport: transport)
        }
    }

    @discardableResult
    public func report(
        operation: String,
        errorType: String,
        level: String = "error",
        message: String? = nil,
        tags: [String: String] = [:],
        transport: @escaping ErrorsEnvelopeTransport = urlSessionEnvelopeTransport()
    ) async -> Bool {
        var allTags = tags
        allTags["component"] = component
        return await client.reportOrQueue(
            operation: operation,
            errorType: errorType,
            level: level,
            message: message,
            tags: allTags,
            queue: queue,
            transport: transport
        )
    }
}
