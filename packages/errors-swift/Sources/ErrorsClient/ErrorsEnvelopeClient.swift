public import Foundation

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
        guard let components = URLComponents(string: trimmed) else {
            throw .invalidFormat
        }
        guard let parsedScheme = components.scheme,
            parsedScheme == "http" || parsedScheme == "https"
        else {
            throw .invalidScheme
        }
        if components.query != nil || components.fragment != nil {
            throw .queryOrFragmentNotAllowed
        }
        guard let user = components.user, !user.isEmpty else {
            throw .missingPublicKey
        }
        if components.password != nil {
            throw .passwordNotAllowed
        }
        guard let parsedHost = components.host, !parsedHost.isEmpty else {
            throw .invalidFormat
        }
        let project = components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !project.isEmpty, project.allSatisfy(\.isASCII), project.allSatisfy(\.isNumber) else {
            throw .invalidProjectId
        }
        self.scheme = parsedScheme
        self.publicKey = user
        self.host = parsedHost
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

    /// Canonical DSN string preserving scheme, public key, host, optional port, and project ID.
    public var dsnString: String {
        let authority = port.map { "\(host):\($0)" } ?? host
        return "\(scheme)://\(publicKey)@\(authority)/\(projectId)"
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

/// Lightweight first-party Errors reporter speaking the Sentry envelope protocol
/// to `https://logging.sjer.red`. Events keep the whole message and cause chain;
/// `ErrorScrubber` removes credentials. Never pass request bodies, headers or
/// user details other than an ID as tags.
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

    /// Build a Sentry envelope for an error, with its whole chain of causes.
    public func buildEnvelope(
        operation: String,
        error: any Error,
        tags: [String: String] = [:],
        level: String = "error"
    ) throws -> Data {
        let causes = ReportedCause.chain(of: error)
        let errorType = causes.last?.type ?? "Error"
        var payload = basePayload(
            operation: operation, errorType: errorType, tags: tags, level: level)
        payload["message"] = "\(service) failure in \(operation)"
        payload["exception"] = [
            "values": causes.map {
                ["type": $0.type, "value": ErrorScrubber.scrubText($0.message)]
            }
        ]
        // Swift errors carry no stack, and their messages name single objects.
        payload["fingerprint"] = [service, operation, errorType]
        return try envelope(payload)
    }

    /// Build a Sentry envelope for a failure that has no error value.
    public func buildEnvelope(
        operation: String,
        errorType: String,
        level: String = "error",
        message: String? = nil,
        tags: [String: String] = [:]
    ) throws -> Data {
        var payload = basePayload(
            operation: operation, errorType: errorType, tags: tags, level: level)
        let detail = message.map { ": \($0)" } ?? ""
        payload["message"] = ErrorScrubber.scrubText(
            "\(service) failure in \(operation): \(errorType)\(detail)"
        )
        return try envelope(payload)
    }

    private func basePayload(
        operation: String,
        errorType: String,
        tags: [String: String],
        level: String
    ) -> [String: Any] {
        var allTags = tags
        allTags["service"] = service
        allTags["operation"] = operation
        allTags["error_type"] = errorType
        var payload: [String: Any] = [
            "event_id": UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased(),
            "level": level,
            "platform": "cocoa",
            "environment": environment,
            "logger": service,
            "tags": ErrorScrubber.scrubTags(allTags),
        ]
        if let release, !release.isEmpty {
            payload["release"] = release
        }
        return payload
    }

    private func envelope(_ payload: [String: Any]) throws -> Data {
        let eventJson = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
        let header = "{\"dsn\":\"\(dsn.dsnString)\"}\n{\"type\":\"event\"}\n"
        var envelope = Data(header.utf8)
        envelope.append(eventJson)
        return envelope
    }

    /// Construct a `URLRequest` from a prebuilt Sentry envelope payload.
    public func makeRequest(envelopeData: Data) throws -> URLRequest {
        guard let url = dsn.envelopeURL else {
            throw ErrorsDsnError.invalidFormat
        }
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

    /// Construct a `URLRequest` that reports an error via `URLSession`.
    public func makeRequest(
        operation: String,
        error: any Error,
        tags: [String: String] = [:],
        level: String = "error"
    ) throws -> URLRequest {
        try makeRequest(
            envelopeData: buildEnvelope(
                operation: operation, error: error, tags: tags, level: level)
        )
    }

    /// Construct a `URLRequest` that reports a failure with no error value.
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
        error: any Error,
        tags: [String: String] = [:],
        level: String = "error",
        session: URLSession = .shared
    ) async {
        do {
            let request = try makeRequest(
                operation: operation, error: error, tags: tags, level: level)
            _ = try await session.data(for: request)
        } catch {
            // Telemetry failures must never disrupt the native app.
        }
    }

    /// Fire-and-forget report of a failure that has no error value.
    public func report(
        operation: String,
        errorType: String,
        level: String = "error",
        message: String? = nil,
        tags: [String: String] = [:],
        session: URLSession = .shared
    ) async {
        do {
            let request = try makeRequest(
                operation: operation, errorType: errorType, level: level, message: message,
                tags: tags
            )
            _ = try await session.data(for: request)
        } catch {
            // Telemetry failures must never disrupt the native app.
        }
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
        let envelope: Data
        let request: URLRequest
        do {
            envelope = try buildEnvelope(
                operation: operation, errorType: errorType, level: level, message: message,
                tags: tags
            )
            request = try makeRequest(envelopeData: envelope)
        } catch {
            return false
        }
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
