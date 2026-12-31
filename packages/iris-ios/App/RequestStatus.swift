import Foundation

extension IrisClient {
    func requestStatus(_ shareID: UUID) async throws -> IrisRequestStatus {
        let response = try await Self.nativeData(
            for: request("requests/\(shareID.uuidString.lowercased())"))
        let status: IrisRequestStatus = try Self.decode(response)
        guard NotificationRoute.validSession(status.sessionId) else {
            throw IrisError.invalidResponse
        }
        return status
    }
}
