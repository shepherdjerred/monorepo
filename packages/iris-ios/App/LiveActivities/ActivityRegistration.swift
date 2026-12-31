import Foundation

struct ActivityRegistration: Sendable {
    let installationID: String

    func register(
        activityID: String, attributes: IrisActivityAttributes, token: Data
    ) async throws {
        #if DEBUG
            let environment = "sandbox"
        #else
            let environment = "production"
        #endif
        try await post(
            "register",
            payload: [
                "installationId": installationID,
                "activityId": activityID,
                "sessionId": attributes.sessionId,
                "messageId": attributes.messageId,
                "token": token.map { String(format: "%02x", $0) }.joined(),
                "environment": environment,
            ])
    }

    func unregister(activityID: String) async throws {
        try await post(
            "unregister",
            payload: [
                "installationId": installationID,
                "activityId": activityID,
            ])
    }

    private func post(_ action: String, payload: [String: String]) async throws {
        struct Receipt: Decodable { let ok: Bool }
        let url = IrisServer.current.root.appending(path: "api/ios/push/activity/\(action)")
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(payload)
        let response = try await IrisClient.nativeData(for: request)
        let receipt: Receipt = try IrisClient.decode(response)
        guard receipt.ok else { throw IrisError.invalidResponse }
    }
}
