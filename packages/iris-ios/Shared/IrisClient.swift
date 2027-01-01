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

    func request(_ path: String) -> URLRequest {
        var request = URLRequest(url: server.root.appending(path: "api/ios/\(path)"))
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.timeoutInterval = 25
        return request
    }

    static func nativeData(for request: URLRequest) async throws -> (Data, URLResponse) {
        try await session.data(for: request, delegate: DirectRequest())
    }

    static func nativeUpload(
        for request: URLRequest, fromFile file: URL
    ) async throws -> (Data, URLResponse) {
        try await session.upload(for: request, fromFile: file, delegate: DirectRequest())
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

    private func shareRequest(boundary: String) -> URLRequest {
        var upload = request("share")
        upload.httpMethod = "POST"
        upload.setValue(
            "multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        return upload
    }

    private func shareReceipt(_ result: (Data, URLResponse)) throws -> String {
        struct Receipt: Decodable { let sessionId: String }
        let response: Receipt = try Self.decode(result)
        guard NotificationRoute.validSession(response.sessionId) else {
            throw IrisError.invalidResponse
        }
        return response.sessionId
    }

    @discardableResult
    func send(_ draft: ShareDraft, in directory: URL) async throws -> String {
        let boundary = "iris-\(UUID())"
        let body = directory.appending(path: boundary)
        defer { ShareDraft.cleanUp(body) }
        try draft.encode(to: body, boundary: boundary)
        return try shareReceipt(
            await Self.nativeUpload(for: shareRequest(boundary: boundary), fromFile: body))
    }

    @discardableResult
    func sendText(_ draft: ShareDraft) async throws -> String {
        let boundary = "iris-\(UUID())"
        var upload = shareRequest(boundary: boundary)
        upload.httpBody = try draft.encodeText(boundary: boundary)
        return try shareReceipt(await Self.nativeData(for: upload))
    }

    struct ApprovalTarget: Decodable {
        let sessionId: String
        let approvalId: String?
    }

    func approval(_ reference: UUID) async throws -> ApprovalTarget {
        let result = try await Self.nativeData(
            for: request("approvals/\(reference.uuidString.lowercased())"))
        let approval: ApprovalTarget = try Self.decode(result)
        guard NotificationRoute.validSession(approval.sessionId),
            approval.approvalId.map(NotificationRoute.validApproval) ?? true
        else {
            throw IrisError.invalidResponse
        }
        return approval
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
