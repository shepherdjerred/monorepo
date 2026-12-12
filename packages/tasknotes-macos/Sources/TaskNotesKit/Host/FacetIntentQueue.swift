public import Foundation

/// Minimal nonsecret App Group capture envelope queued by Siri, App Intents, and Share Extension.
public struct FacetIntentCapture: Codable, Sendable, Equatable, Identifiable {
    public let schemaVersion: UInt32
    public let id: String
    public let title: String
    public let description: String?
    public let at: String
    public let today: String
    public let timezone: String

    public init(
        schemaVersion: UInt32 = 2,
        id: String,
        title: String,
        description: String? = nil,
        at: String,
        today: String,
        timezone: String
    ) {
        self.schemaVersion = schemaVersion
        self.id = id
        self.title = title
        self.description = description
        self.at = at
        self.today = today
        self.timezone = timezone
    }
}

/// Minimal nonsecret App Group task completion action queued by interactive widgets.
public struct FacetIntentCompletion: Codable, Sendable, Equatable, Identifiable {
    public let schemaVersion: UInt32
    public let id: String
    public let taskId: String
    public let at: String

    public init(
        schemaVersion: UInt32 = 2,
        id: String,
        taskId: String,
        at: String
    ) {
        self.schemaVersion = schemaVersion
        self.id = id
        self.taskId = taskId
        self.at = at
    }
}

public enum FacetIntentError: Error, LocalizedError, Sendable, Equatable {
    case invalidTitle
    case unavailableGroup
    case invalidCaptureRecord

    public var errorDescription: String? {
        switch self {
        case .invalidTitle:
            "Enter a non-empty task title of at most 8,192 UTF-8 bytes."
        case .unavailableGroup:
            "Facet cannot access its shared quick-add storage."
        case .invalidCaptureRecord:
            "A queued quick-add record could not be validated."
        }
    }
}

/// Durable file-backed queue for App Intents, Widget, and Share Extension actions.
public struct FacetIntentQueue: Sendable {
    private let capturesDirectory: URL
    private let completionsDirectory: URL
    private let quarantineDirectory: URL

    public init(directory: URL) throws {
        capturesDirectory = directory.appendingPathComponent("captures", isDirectory: true)
        completionsDirectory = directory.appendingPathComponent("completions", isDirectory: true)
        quarantineDirectory = directory.appendingPathComponent("quarantine", isDirectory: true)
        try FileManager.default.createDirectory(
            at: capturesDirectory,
            withIntermediateDirectories: true
        )
        try FileManager.default.createDirectory(
            at: completionsDirectory,
            withIntermediateDirectories: true
        )
    }

    public func enqueue(
        title: String,
        description: String? = nil,
        at: Date = .now,
        timeZone: TimeZone = .current
    ) throws -> FacetIntentCapture {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.utf8.count <= 8_192 else {
            throw FacetIntentError.invalidTitle
        }
        let cleanedDescription = description?.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedDescription =
            cleanedDescription?.isEmpty == false ? cleanedDescription : nil
        if let normalizedDescription, normalizedDescription.utf8.count > 32_768 {
            throw FacetIntentError.invalidCaptureRecord
        }
        let formatter = ISO8601DateFormatter()
        let capture = FacetIntentCapture(
            id: UUID().uuidString.lowercased(),
            title: trimmed,
            description: normalizedDescription,
            at: formatter.string(from: at),
            today: ViewerCalendar.civilDateString(for: at, timeZone: timeZone),
            timezone: timeZone.identifier
        )
        try validate(capture)
        let destination = capturesDirectory.appendingPathComponent("\(capture.id).json")
        let encoded = try JSONEncoder().encode(capture)
        try encoded.write(to: destination, options: .atomic)
        return capture
    }

    public func enqueueCompletion(
        taskId: String,
        at: Date = .now
    ) throws -> FacetIntentCompletion {
        let trimmed = taskId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.utf8.count <= 256 else {
            throw FacetIntentError.invalidCaptureRecord
        }
        let formatter = ISO8601DateFormatter()
        let completion = FacetIntentCompletion(
            id: UUID().uuidString.lowercased(),
            taskId: trimmed,
            at: formatter.string(from: at)
        )
        try validateCompletion(completion)
        let destination = completionsDirectory.appendingPathComponent("\(completion.id).json")
        let encoded = try JSONEncoder().encode(completion)
        try encoded.write(to: destination, options: .atomic)
        return completion
    }

    /// Reads valid pending captures and quarantines any corrupt capture file so one poison
    /// payload never blocks subsequent valid captures.
    public func pending(limit: Int = 128) throws -> [FacetIntentCapture] {
        guard (1...128).contains(limit) else { throw FacetIntentError.invalidCaptureRecord }
        let entries = try FileManager.default.contentsOfDirectory(
            at: capturesDirectory,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        )
        let jsonFiles =
            entries
            .filter { $0.pathExtension == "json" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }

        var results: [FacetIntentCapture] = []
        let decoder = JSONDecoder()
        for fileURL in jsonFiles.prefix(limit) {
            do {
                let bytes = try Data(contentsOf: fileURL)
                guard bytes.count <= 65_536 else {
                    throw FacetIntentError.invalidCaptureRecord
                }
                let decoded = try decoder.decode(FacetIntentCapture.self, from: bytes)
                try validate(decoded)
                results.append(decoded)
            } catch {
                quarantineCorruptFile(fileURL)
            }
        }
        return results.sorted {
            if $0.at != $1.at { return $0.at < $1.at }
            return $0.id < $1.id
        }
    }

    /// Reads valid pending widget completions and quarantines corrupt records.
    public func pendingCompletions(limit: Int = 128) throws -> [FacetIntentCompletion] {
        guard (1...128).contains(limit) else { throw FacetIntentError.invalidCaptureRecord }
        let entries = try FileManager.default.contentsOfDirectory(
            at: completionsDirectory,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        )
        let jsonFiles =
            entries
            .filter { $0.pathExtension == "json" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }

        var results: [FacetIntentCompletion] = []
        let decoder = JSONDecoder()
        for fileURL in jsonFiles.prefix(limit) {
            do {
                let bytes = try Data(contentsOf: fileURL)
                guard bytes.count <= 8_192 else {
                    throw FacetIntentError.invalidCaptureRecord
                }
                let decoded = try decoder.decode(FacetIntentCompletion.self, from: bytes)
                try validateCompletion(decoded)
                results.append(decoded)
            } catch {
                quarantineCorruptFile(fileURL)
            }
        }
        return results.sorted {
            if $0.at != $1.at { return $0.at < $1.at }
            return $0.id < $1.id
        }
    }

    public func quarantinedFiles() throws -> [URL] {
        guard FileManager.default.fileExists(atPath: quarantineDirectory.path) else {
            return []
        }
        return try FileManager.default.contentsOfDirectory(
            at: quarantineDirectory,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        )
        .sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    public func acknowledge(id: String) throws {
        guard UUID(uuidString: id) != nil else { throw FacetIntentError.invalidCaptureRecord }
        let fileURL = capturesDirectory.appendingPathComponent("\(id.lowercased()).json")
        if FileManager.default.fileExists(atPath: fileURL.path) {
            try FileManager.default.removeItem(at: fileURL)
        }
    }

    public func acknowledgeCompletion(id: String) throws {
        guard UUID(uuidString: id) != nil else { throw FacetIntentError.invalidCaptureRecord }
        let fileURL = completionsDirectory.appendingPathComponent("\(id.lowercased()).json")
        if FileManager.default.fileExists(atPath: fileURL.path) {
            try FileManager.default.removeItem(at: fileURL)
        }
    }

    private func quarantineCorruptFile(_ fileURL: URL) {
        let fileManager = FileManager.default
        do {
            try fileManager.createDirectory(
                at: quarantineDirectory,
                withIntermediateDirectories: true
            )
            var destination = quarantineDirectory.appendingPathComponent(fileURL.lastPathComponent)
            if fileManager.fileExists(atPath: destination.path) {
                let unique =
                    "\(UUID().uuidString.prefix(8).lowercased())-\(fileURL.lastPathComponent)"
                destination = quarantineDirectory.appendingPathComponent(unique)
            }
            try fileManager.moveItem(at: fileURL, to: destination)
        } catch {
            do {
                try fileManager.removeItem(at: fileURL)
            } catch {
                // Best-effort cleanup if filesystem is read-only.
            }
        }
    }

    private func validate(_ capture: FacetIntentCapture) throws {
        guard capture.schemaVersion == 1 || capture.schemaVersion == 2,
            UUID(uuidString: capture.id) != nil,
            !capture.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            capture.title.utf8.count <= 8_192,
            (capture.description?.utf8.count ?? 0) <= 32_768,
            TimeZone(identifier: capture.timezone) != nil,
            ViewerCalendar.parseISO8601(capture.at) != nil,
            capture.today.count == 10
        else {
            throw FacetIntentError.invalidCaptureRecord
        }
    }

    private func validateCompletion(_ completion: FacetIntentCompletion) throws {
        guard completion.schemaVersion == 2,
            UUID(uuidString: completion.id) != nil,
            !completion.taskId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            completion.taskId.utf8.count <= 256,
            ViewerCalendar.parseISO8601(completion.at) != nil
        else {
            throw FacetIntentError.invalidCaptureRecord
        }
    }
}
