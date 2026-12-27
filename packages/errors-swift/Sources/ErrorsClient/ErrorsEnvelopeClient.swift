public import Foundation

/// Canonical public ingest host for first-party Errors.
public let firstPartyErrorsPublicHost = "logging.sjer.red"

/// Errors produced when parsing a Sentry-compatible Errors DSN.
public enum ErrorsDsnError: Error, Equatable, Sendable {
    case invalidFormat
    case invalidScheme
    case missingPublicKey
    case passwordNotAllowed
    case invalidProjectId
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
        guard let scheme = components.scheme, scheme == "http" || scheme == "https" else {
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
        guard let host = components.host, !host.isEmpty else {
            throw .invalidFormat
        }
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

    /// Build a privacy-safe Sentry envelope carrying fixed operation/category
    /// metadata only (never free-text user content or file paths).
    public func buildEnvelope(
        operation: String,
        errorType: String,
        level: String = "error"
    ) throws -> Data {
        var payload: [String: Any] = [
            "event_id": UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased(),
            "level": level,
            "platform": "cocoa",
            "environment": environment,
            "logger": service,
            "message": "\(service) failure in \(operation): \(errorType)",
            "tags": [
                "service": service,
                "operation": operation,
                "error_type": errorType,
            ],
        ]
        if let release, !release.isEmpty {
            payload["release"] = release
        }
        let eventJson = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
        var envelope = Data(
            "{\"dsn\":\"\(dsn.scheme)://\(dsn.publicKey)@\(dsn.host)/\(dsn.projectId)\"}\n{\"type\":\"event\"}\n"
                .utf8)
        envelope.append(eventJson)
        return envelope
    }

    /// Construct a `URLRequest` ready to send via `URLSession`.
    public func makeRequest(
        operation: String,
        errorType: String,
        level: String = "error"
    ) throws -> URLRequest {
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
        request.httpBody = try buildEnvelope(
            operation: operation,
            errorType: errorType,
            level: level
        )
        return request
    }

    /// Fire-and-forget report using `URLSession.shared`; transport errors are swallowed
    /// so telemetry never disrupts the native app.
    public func report(
        operation: String,
        errorType: String,
        level: String = "error",
        session: URLSession = .shared
    ) async {
        guard
            let request = try? makeRequest(operation: operation, errorType: errorType, level: level)
        else {
            return
        }
        _ = try? await session.data(for: request)
    }
}
