public import Foundation

/// Typed errors surfaced when encoding, decoding, or validating Watch sync payloads.
public enum FacetWatchTransferError: Error, LocalizedError, Sendable, Equatable {
    case invalidPayload
    case payloadTooLarge
    case unsupportedSchemaVersion(UInt32)

    public var errorDescription: String? {
        switch self {
        case .invalidPayload:
            "The Apple Watch sync payload could not be decoded or validated."
        case .payloadTooLarge:
            "The Apple Watch sync payload exceeded the transfer size limit."
        case .unsupportedSchemaVersion(let version):
            "Unsupported Apple Watch sync schema version (\(version))."
        }
    }
}

/// Action initiated on Apple Watch and relayed to the paired iPhone app over WatchConnectivity.
public struct FacetWatchCommand: Codable, Sendable, Equatable, Identifiable {
    public enum Kind: String, Codable, Sendable, Equatable {
        case completeTask = "complete_task"
        case reopenTask = "reopen_task"
        case quickCapture = "quick_capture"
    }

    public static let currentSchemaVersion: UInt32 = 1
    public static let maximumPayloadBytes = 64 * 1_024

    public let schemaVersion: UInt32
    public let id: String
    public let kind: Kind
    public let taskId: String?
    public let rawCaptureText: String?
    public let at: String
    public let today: String
    public let timezone: String

    public init(
        schemaVersion: UInt32 = FacetWatchCommand.currentSchemaVersion,
        id: String = UUID().uuidString.lowercased(),
        kind: Kind,
        taskId: String? = nil,
        rawCaptureText: String? = nil,
        at: String,
        today: String,
        timezone: String
    ) {
        self.schemaVersion = schemaVersion
        self.id = id
        self.kind = kind
        self.taskId = taskId
        self.rawCaptureText = rawCaptureText
        self.at = at
        self.today = today
        self.timezone = timezone
    }

    public static func complete(
        taskId: String,
        at: Date = .now,
        timeZone: TimeZone = .current
    ) -> FacetWatchCommand {
        FacetWatchCommand(
            kind: .completeTask,
            taskId: taskId,
            at: ISO8601DateFormatter().string(from: at),
            today: ViewerCalendar.civilDateString(for: at, timeZone: timeZone),
            timezone: timeZone.identifier
        )
    }

    public static func reopen(
        taskId: String,
        at: Date = .now,
        timeZone: TimeZone = .current
    ) -> FacetWatchCommand {
        FacetWatchCommand(
            kind: .reopenTask,
            taskId: taskId,
            at: ISO8601DateFormatter().string(from: at),
            today: ViewerCalendar.civilDateString(for: at, timeZone: timeZone),
            timezone: timeZone.identifier
        )
    }

    public static func quickCapture(
        rawText: String,
        at: Date = .now,
        timeZone: TimeZone = .current
    ) -> FacetWatchCommand {
        FacetWatchCommand(
            kind: .quickCapture,
            rawCaptureText: rawText.trimmingCharacters(in: .whitespacesAndNewlines),
            at: ISO8601DateFormatter().string(from: at),
            today: ViewerCalendar.civilDateString(for: at, timeZone: timeZone),
            timezone: timeZone.identifier
        )
    }

    public func validate() throws {
        guard schemaVersion == Self.currentSchemaVersion else {
            throw FacetWatchTransferError.unsupportedSchemaVersion(schemaVersion)
        }
        guard UUID(uuidString: id) != nil,
            TimeZone(identifier: timezone) != nil,
            ViewerCalendar.parseISO8601(at) != nil,
            today.count == 10
        else {
            throw FacetWatchTransferError.invalidPayload
        }
        switch kind {
        case .completeTask, .reopenTask:
            guard let targetId = taskId?.trimmingCharacters(in: .whitespacesAndNewlines),
                !targetId.isEmpty,
                targetId.utf8.count <= 256
            else {
                throw FacetWatchTransferError.invalidPayload
            }
        case .quickCapture:
            guard let raw = rawCaptureText?.trimmingCharacters(in: .whitespacesAndNewlines),
                !raw.isEmpty,
                raw.utf8.count <= 8_192
            else {
                throw FacetWatchTransferError.invalidPayload
            }
        }
    }

    public func encodeData() throws -> Data {
        try validate()
        let encoded = try JSONEncoder().encode(self)
        guard encoded.count <= Self.maximumPayloadBytes else {
            throw FacetWatchTransferError.payloadTooLarge
        }
        return encoded
    }

    public static func decodeData(_ data: Data) throws -> FacetWatchCommand {
        guard data.count <= Self.maximumPayloadBytes else {
            throw FacetWatchTransferError.payloadTooLarge
        }
        let decoded = try JSONDecoder().decode(FacetWatchCommand.self, from: data)
        try decoded.validate()
        return decoded
    }
}
