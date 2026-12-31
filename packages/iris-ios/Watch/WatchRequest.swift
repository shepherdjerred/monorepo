import Foundation

struct IrisRequestStatus: Codable, Equatable, Sendable {
    enum Status: String, Codable, Sendable {
        case running
        case needsAttention = "needsYou"
        case done
        case failed
    }

    let sessionId: String
    let status: Status
    let answer: String?
    let updatedAt: String
    let approvalRef: String?

    var date: Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions.insert(.withFractionalSeconds)
        if let parsed = formatter.date(from: updatedAt) { return parsed }
        formatter.formatOptions.remove(.withFractionalSeconds)
        return formatter.date(from: updatedAt)
    }
}

struct IrisDraftSubmission: Codable, Equatable, Sendable {
    let id: UUID
    let text: String
    let destination: String
    let streamID: String?
}

struct IrisVoiceDraft: Codable, Equatable, Sendable {
    var text = ""
    private(set) var lastSubmission: IrisDraftSubmission?

    var canSend: Bool {
        text.utf8.count <= 1024 * 1024
            && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    mutating func submission(
        destination: String = "home", streamID: String? = nil
    ) -> IrisDraftSubmission {
        if let lastSubmission, lastSubmission.text == text,
            lastSubmission.destination == destination, lastSubmission.streamID == streamID
        {
            return lastSubmission
        }
        let next = IrisDraftSubmission(
            id: UUID(), text: text, destination: destination, streamID: streamID)
        lastSubmission = next
        return next
    }
}

enum IrisWatchCommand: Codable, Sendable {
    case send(IrisDraftSubmission)
    case status(UUID)
    case followedRun
}

enum IrisWatchReply: Codable, Equatable, Sendable {
    case sent(sessionID: String)
    case status(IrisRequestStatus?)
    case unavailable(String)
}

struct IrisWatchRequestFrame: Codable, Sendable {
    let correlationID: UUID
    let command: IrisWatchCommand
}

struct IrisWatchReplyFrame: Codable, Sendable {
    let correlationID: UUID
    let reply: IrisWatchReply
}

enum IrisWatchHandoff {
    static let activityType = "red.sjer.iris.continue"
}
