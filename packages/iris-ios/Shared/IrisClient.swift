import Foundation

struct Destination: Decodable, Identifiable, Sendable {
    let id: String
    let title: String
    let activeStreamId: String?
}

enum IrisError: LocalizedError {
    case rejected(Int, String)
    case invalidResponse
    case share(String)

    var errorDescription: String? {
        switch self {
        case .rejected(_, let message), .share(let message): message
        case .invalidResponse: "Iris returned an unexpected response."
        }
    }
}

private final class DirectRequest: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest
    ) async -> URLRequest? {
        // Never forward APNs credentials or a shared file to a redirect target.
        nil
    }
}

struct IrisClient: Sendable {
    private static let session = URLSession(configuration: .ephemeral)
    private let server = IrisServer.current
    private let delegate = DirectRequest()

    private func request(_ path: String) -> URLRequest {
        var request = URLRequest(url: server.root.appending(path: "api/ios/\(path)"))
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.timeoutInterval = 25
        return request
    }

    private struct Failure: Decodable { let error: String }

    static func decode<Response: Decodable>(_ result: (Data, URLResponse)) throws -> Response {
        let (data, response) = result
        guard let http = response as? HTTPURLResponse else { throw IrisError.invalidResponse }
        let decoder = JSONDecoder()
        guard (200..<300).contains(http.statusCode) else {
            throw IrisError.rejected(
                http.statusCode, try decoder.decode(Failure.self, from: data).error)
        }
        return try decoder.decode(Response.self, from: data)
    }

    func destinations() async throws -> [Destination] {
        struct Picker: Decodable { let sessions: [Destination] }
        let result = try await Self.session.data(for: request("destinations"), delegate: delegate)
        let response: Picker = try Self.decode(result)
        return response.sessions
    }

    func send(_ draft: ShareDraft, in directory: URL) async throws {
        struct Receipt: Decodable { let sessionId: String }
        let boundary = "iris-\(UUID())"
        let body = directory.appending(path: boundary)
        defer { ShareDraft.cleanUp(body) }
        try draft.encode(to: body, boundary: boundary)
        var upload = request("share")
        upload.httpMethod = "POST"
        upload.setValue(
            "multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        let result = try await Self.session.upload(for: upload, fromFile: body, delegate: delegate)
        let response: Receipt = try Self.decode(result)
        guard NotificationRoute.validSession(response.sessionId) else {
            throw IrisError.invalidResponse
        }
    }

    enum PushAction: String {
        case register, unregister, test
    }

    func push(_ action: PushAction, installationID: String, token: Data? = nil) async throws {
        struct Receipt: Decodable { let ok: Bool }
        var upload = request("push/\(action.rawValue)")
        upload.httpMethod = "POST"
        upload.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var payload = ["installationId": installationID]
        if let token {
            payload["token"] = token.map { String(format: "%02x", $0) }.joined()
            #if DEBUG
                payload["environment"] = "sandbox"
            #else
                payload["environment"] = "production"
            #endif
        }
        upload.httpBody = try JSONEncoder().encode(payload)
        let result = try await Self.session.data(for: upload, delegate: delegate)
        let response: Receipt = try Self.decode(result)
        guard response.ok else { throw IrisError.invalidResponse }
    }
}
