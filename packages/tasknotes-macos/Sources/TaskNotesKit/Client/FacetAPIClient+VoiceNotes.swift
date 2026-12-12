public import Foundation

/// Payload for `POST /api/v1/voice-notes` multipart upload.
public struct FacetVoiceNoteUploadRequest: Sendable, Equatable {
    public let id: String
    public let audioData: Data
    public let fileName: String
    public let mimeType: String
    public let recordedAt: String
    public let durationSeconds: Double
    public let sourceDevice: String

    public init(
        id: String,
        audioData: Data,
        fileName: String,
        mimeType: String = "audio/mp4",
        recordedAt: String,
        durationSeconds: Double,
        sourceDevice: String
    ) {
        self.id = id
        self.audioData = audioData
        self.fileName = fileName
        self.mimeType = mimeType
        self.recordedAt = recordedAt
        self.durationSeconds = durationSeconds
        self.sourceDevice = sourceDevice
    }
}

/// Server response returned when promoting a voice note suggested task into a Facet task.
public struct FacetPromotedVoiceNoteTask: Codable, Sendable, Equatable, Hashable {
    public let task: Task
    public let voiceNote: VoiceNote

    enum CodingKeys: String, CodingKey {
        case task
        case voiceNote = "voice_note"
    }

    public init(task: Task, voiceNote: VoiceNote) {
        self.task = task
        self.voiceNote = voiceNote
    }
}

extension FacetAPIClient {
    /// Uploads a recorded voice note as `multipart/form-data` to `POST /api/v1/voice-notes`.
    public func uploadVoiceNote(_ upload: FacetVoiceNoteUploadRequest) async throws -> VoiceNote {
        let boundary = "FacetBoundary-\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))"
        let body = Self.makeVoiceNoteMultipartBody(upload, boundary: boundary)
        var request = makeRequest(path: "/api/v1/voice-notes", method: "POST")
        request.setValue(
            "multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type"
        )
        request.httpBody = body
        return try await execute(request)
    }

    /// Convenience overload matching explicit multipart upload fields.
    public func uploadVoiceNote(
        id: String,
        audioData: Data,
        fileName: String = "voice-note.m4a",
        mimeType: String = "audio/mp4",
        recordedAt: String,
        durationSeconds: Double,
        sourceDevice: String = "iPhone"
    ) async throws -> VoiceNote {
        try await uploadVoiceNote(
            FacetVoiceNoteUploadRequest(
                id: id,
                audioData: audioData,
                fileName: fileName,
                mimeType: mimeType,
                recordedAt: recordedAt,
                durationSeconds: durationSeconds,
                sourceDevice: sourceDevice
            )
        )
    }

    /// Streams authenticated voice note audio bytes from `GET /api/v1/voice-notes/:id/audio`.
    public func voiceNoteAudio(id: String) async throws -> Data {
        let encodedID = Self.encodePathSegment(id)
        var request = makeRequest(path: "/api/v1/voice-notes/\(encodedID)/audio", method: "GET")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("audio/*, application/octet-stream", forHTTPHeaderField: "Accept")
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw FacetAPIError.badServerResponse(statusCode: -1, body: "Non-HTTP response")
        }
        guard (200...299).contains(http.statusCode) else {
            let bodyString = String(bytes: data, encoding: .utf8) ?? "Audio unavailable"
            throw FacetAPIError.badServerResponse(statusCode: http.statusCode, body: bodyString)
        }
        return data
    }

    /// Promotes a suggested task into a real Facet task via
    /// `POST /api/v1/voice-notes/:id/suggested-tasks/:suggestedId/promote`.
    public func promoteSuggestedTask(
        voiceNoteID: String,
        suggestedTaskID: String
    ) async throws -> FacetPromotedVoiceNoteTask {
        let noteSegment = Self.encodePathSegment(voiceNoteID)
        let suggestionSegment = Self.encodePathSegment(suggestedTaskID)
        let path = "/api/v1/voice-notes/\(noteSegment)/suggested-tasks/\(suggestionSegment)/promote"
        let request = makeRequest(path: path, method: "POST")
        return try await execute(request)
    }

    /// Dismisses a suggested task on a voice note via
    /// `POST /api/v1/voice-notes/:id/suggested-tasks/:suggestedId/dismiss`.
    public func dismissSuggestedTask(
        voiceNoteID: String,
        suggestedTaskID: String
    ) async throws -> VoiceNote {
        let noteSegment = Self.encodePathSegment(voiceNoteID)
        let suggestionSegment = Self.encodePathSegment(suggestedTaskID)
        let path = "/api/v1/voice-notes/\(noteSegment)/suggested-tasks/\(suggestionSegment)/dismiss"
        let request = makeRequest(path: path, method: "POST")
        return try await execute(request)
    }

    /// Requests server reprocessing for a failed or stale voice note via
    /// `POST /api/v1/voice-notes/:id/reprocess`.
    public func reprocessVoiceNote(id: String) async throws -> VoiceNote {
        let encodedID = Self.encodePathSegment(id)
        let request = makeRequest(
            path: "/api/v1/voice-notes/\(encodedID)/reprocess", method: "POST")
        return try await execute(request)
    }

    private static func encodePathSegment(_ raw: String) -> String {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/")
        return raw.addingPercentEncoding(withAllowedCharacters: allowed) ?? raw
    }

    private static func sanitizeHeaderValue(_ raw: String) -> String {
        raw.replacingOccurrences(of: "\r", with: "")
            .replacingOccurrences(of: "\n", with: "")
            .replacingOccurrences(of: "\"", with: "_")
    }

    internal static func makeVoiceNoteMultipartBody(
        _ upload: FacetVoiceNoteUploadRequest,
        boundary: String
    ) -> Data {
        var body = Data()
        let fields: [(String, String)] = [
            ("id", upload.id),
            ("recorded_at", upload.recordedAt),
            ("duration_seconds", String(upload.durationSeconds)),
            ("source_device", upload.sourceDevice),
        ]
        for (name, value) in fields {
            body.append(Data("--\(boundary)\r\n".utf8))
            body.append(Data("Content-Disposition: form-data; name=\"\(name)\"\r\n\r\n".utf8))
            body.append(Data("\(value)\r\n".utf8))
        }
        let safeFileName = sanitizeHeaderValue(upload.fileName)
        let safeMimeType = sanitizeHeaderValue(upload.mimeType)
        body.append(Data("--\(boundary)\r\n".utf8))
        body.append(
            Data(
                "Content-Disposition: form-data; name=\"audio\"; filename=\"\(safeFileName)\"\r\n"
                    .utf8
            )
        )
        body.append(Data("Content-Type: \(safeMimeType)\r\n\r\n".utf8))
        body.append(upload.audioData)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        return body
    }
}
