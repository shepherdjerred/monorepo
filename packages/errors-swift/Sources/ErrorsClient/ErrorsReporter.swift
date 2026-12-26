public import Foundation
import Synchronization

#if canImport(MetricKit) && !os(watchOS)
    import MetricKit
#endif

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
        do {
            try FileManager.default.createDirectory(
                at: directory, withIntermediateDirectories: true
            )
            let stamp = String(format: "%016llu", UInt64(Date().timeIntervalSince1970 * 1000))
            let fileURL = directory.appendingPathComponent(
                "\(stamp)-\(UUID().uuidString.lowercased()).envelope"
            )
            try envelopeData.write(to: fileURL, options: [.atomic])
            trimOverflow(in: directory, maxQueuedEvents: max(1, maxQueuedEvents))
        } catch {
            // Disk errors must never disrupt the native app.
        }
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
            let request: URLRequest
            do {
                let data = try Data(contentsOf: fileURL)
                request = try client.makeRequest(envelopeData: data)
            } catch {
                Self.removeQuietly(fileURL)
                continue
            }
            do {
                let status = try await transport(request)
                if (200..<300).contains(status) {
                    delivered += 1
                    Self.removeQuietly(fileURL)
                } else if (400..<500).contains(status), status != 429 {
                    Self.removeQuietly(fileURL)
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
        do {
            let items = try FileManager.default.contentsOfDirectory(
                at: directory, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]
            )
            return items.filter { $0.pathExtension == "envelope" }.sorted {
                $0.lastPathComponent < $1.lastPathComponent
            }
        } catch {
            return []
        }
    }

    private static func trimOverflow(in directory: URL, maxQueuedEvents: Int) {
        let files = sortedEnvelopeFiles(in: directory)
        guard files.count > maxQueuedEvents else { return }
        for fileURL in files.prefix(files.count - maxQueuedEvents) {
            removeQuietly(fileURL)
        }
    }

    private static func removeQuietly(_ fileURL: URL) {
        do {
            try FileManager.default.removeItem(at: fileURL)
        } catch {
            // Best-effort cleanup.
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
        do {
            let data = try context.client.buildEnvelope(
                operation: "apple.uncaught_exception",
                errorType: typeName,
                level: "fatal",
                message:
                    "\(context.client.service) uncaught exception (\(context.component)): \(typeName)",
                tags: ["component": context.component, "crash_source": "nsexception"]
            )
            ErrorsOfflineQueue.enqueueSynchronously(
                envelopeData: data, directory: context.queueDirectory)
        } catch {
            // Crash-path telemetry must never throw.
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
                let summary =
                    "\(client.service) Apple crash report (\(component), v\(appVersion)): "
                    + "exception=\(exceptionType) signal=\(signal)"
                Task {
                    await client.reportOrQueue(
                        operation: "apple.crash_report",
                        errorType: "MXCrashDiagnostic(\(exceptionType)/\(signal))",
                        level: "fatal",
                        message: summary,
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
        let pendingQueue = queue
        let envelopeClient = client
        Task.detached(priority: .utility) {
            _ = await pendingQueue.flush(client: envelopeClient, transport: transport)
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
