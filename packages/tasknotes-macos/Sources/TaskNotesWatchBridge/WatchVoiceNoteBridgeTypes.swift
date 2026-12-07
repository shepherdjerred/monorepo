import Foundation

/// Property-list-compatible metadata transferred alongside an audio file over WatchConnectivity.
public struct WatchVoiceNoteTransferMetadata: Codable, Sendable, Equatable {
    public let id: String
    public let recordedAt: String
    public let durationSeconds: Double
    public let sourceDevice: String
    public let audioMimeType: String
    public let fileName: String

    public init(
        id: String,
        recordedAt: String,
        durationSeconds: Double,
        sourceDevice: String,
        audioMimeType: String = "audio/mp4",
        fileName: String
    ) {
        self.id = id
        self.recordedAt = recordedAt
        self.durationSeconds = durationSeconds
        self.sourceDevice = sourceDevice
        self.audioMimeType = audioMimeType
        self.fileName = fileName
    }

    public func toTransferDictionary() -> [String: Any] {
        [
            "id": id,
            "recordedAt": recordedAt,
            "durationSeconds": durationSeconds,
            "sourceDevice": sourceDevice,
            "audioMimeType": audioMimeType,
            "fileName": fileName,
        ]
    }

    public init?(transferDictionary: [String: Any]) {
        guard
            let rawID = transferDictionary["id"] as? String, !rawID.isEmpty,
            let rawRecordedAt = transferDictionary["recordedAt"] as? String,
            !rawRecordedAt.isEmpty,
            let rawSourceDevice = transferDictionary["sourceDevice"] as? String,
            !rawSourceDevice.isEmpty,
            let rawAudioMimeType = transferDictionary["audioMimeType"] as? String,
            !rawAudioMimeType.isEmpty,
            let rawFileName = transferDictionary["fileName"] as? String, !rawFileName.isEmpty
        else {
            return nil
        }

        let duration: Double
        if let rawDouble = transferDictionary["durationSeconds"] as? Double {
            duration = rawDouble
        } else if let rawNumber = transferDictionary["durationSeconds"] as? NSNumber {
            duration = rawNumber.doubleValue
        } else {
            return nil
        }
        guard duration.isFinite, duration >= 0 else { return nil }

        self.id = rawID
        self.recordedAt = rawRecordedAt
        self.durationSeconds = duration
        self.sourceDevice = rawSourceDevice
        self.audioMimeType = rawAudioMimeType
        self.fileName = rawFileName
    }
}

/// Compact summary of a synced voice note sent from iOS to Apple Watch via application context.
public struct WatchVoiceNoteStatusItem: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let title: String
    public let statusRaw: String
    public let recordedAt: String

    public init(id: String, title: String, statusRaw: String, recordedAt: String) {
        self.id = id
        self.title = title
        self.statusRaw = statusRaw
        self.recordedAt = recordedAt
    }

    public func toDictionary() -> [String: Any] {
        [
            "id": id,
            "title": title,
            "statusRaw": statusRaw,
            "recordedAt": recordedAt,
        ]
    }

    public init?(dictionary: [String: Any]) {
        guard
            let rawID = dictionary["id"] as? String, !rawID.isEmpty,
            let rawTitle = dictionary["title"] as? String,
            let rawStatus = dictionary["statusRaw"] as? String, !rawStatus.isEmpty,
            let rawRecordedAt = dictionary["recordedAt"] as? String, !rawRecordedAt.isEmpty
        else {
            return nil
        }
        self.id = rawID
        self.title = rawTitle
        self.statusRaw = rawStatus
        self.recordedAt = rawRecordedAt
    }
}

/// Snapshot of recent voice note statuses encoded for `WCSession.updateApplicationContext`.
public struct WatchVoiceNoteStatusSnapshot: Codable, Sendable, Equatable {
    public static let contextKey = "facet.voiceNotes.statusSnapshot"

    public let items: [WatchVoiceNoteStatusItem]
    public let updatedAt: String

    public init(items: [WatchVoiceNoteStatusItem], updatedAt: String) {
        self.items = items
        self.updatedAt = updatedAt
    }

    public func toApplicationContext() -> [String: Any] {
        [
            Self.contextKey: [
                "items": items.map { $0.toDictionary() },
                "updatedAt": updatedAt,
            ]
        ]
    }

    public init?(applicationContext: [String: Any]) {
        let payload: [String: Any]
        if let wrapped = applicationContext[Self.contextKey] as? [String: Any] {
            payload = wrapped
        } else {
            payload = applicationContext
        }
        guard
            let rawUpdatedAt = payload["updatedAt"] as? String, !rawUpdatedAt.isEmpty,
            let rawItems = payload["items"] as? [[String: Any]]
        else {
            return nil
        }
        var decoded: [WatchVoiceNoteStatusItem] = []
        decoded.reserveCapacity(rawItems.count)
        for entry in rawItems {
            guard let item = WatchVoiceNoteStatusItem(dictionary: entry) else { return nil }
            decoded.append(item)
        }
        self.items = decoded
        self.updatedAt = rawUpdatedAt
    }
}
