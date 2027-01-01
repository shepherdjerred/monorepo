import Foundation
import OSLog

struct SharedFile: Equatable, Identifiable, Sendable {
    let url: URL
    let name: String
    let mediaType: String
    let bytes: Int
    var id: URL { url }

    var filename: String {
        let delimiters = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "\"/\\"))
        return name.components(separatedBy: delimiters).joined(separator: "_")
    }
}

struct ShareDraft: Equatable, Sendable {
    static let maxFileBytes = 50 * 1024 * 1024
    static let maxBytes = 100 * 1024 * 1024
    var shareID = UUID()
    var destination = "new"
    var text = ""
    var steerStreamID: String?
    var files: [SharedFile] = []

    var validation: String? {
        if text.utf8.count > 1024 * 1024 { return "Shorten the text to less than 1 MB." }
        if files.contains(where: { !(1...Self.maxFileBytes).contains($0.bytes) }) {
            return "Choose nonempty files up to 50 MB each."
        }
        if files.reduce(0, { $0 + $1.bytes }) > Self.maxBytes {
            return "Choose up to 100 MB of files."
        }
        if files.isEmpty && text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return "Add a message or a file."
        }
        return nil
    }

    func encode(to url: URL, boundary: String) throws {
        if let validation { throw IrisError.share(validation) }
        try Data().write(to: url, options: .completeFileProtection)
        let output = try FileHandle(forWritingTo: url)
        defer { output.closeFile() }
        func write(_ string: String) throws {
            try output.write(contentsOf: Data(string.utf8))
        }
        func field(_ name: String, _ content: String) throws {
            try write(
                "--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(content)\r\n"
            )
        }
        try field("shareId", shareID.uuidString)
        try field("destination", destination)
        try field("text", text)
        if let steerStreamID { try field("steerStreamId", steerStreamID) }
        for file in files {
            try Task.checkCancellation()
            try write(
                "--\(boundary)\r\nContent-Disposition: form-data; name=\"files\"; filename=\"\(file.filename)\"\r\n"
            )
            try write("Content-Type: \(file.mediaType)\r\n\r\n")
            let input = try FileHandle(forReadingFrom: file.url)
            defer { input.closeFile() }
            while let chunk = try input.read(upToCount: 256 * 1024), !chunk.isEmpty {
                try output.write(contentsOf: chunk)
            }
            try write("\r\n")
        }
        try write("--\(boundary)--\r\n")
    }

    static func cleanUp(_ path: URL) {
        do {
            try FileManager.default.removeItem(at: path)
        } catch let failure as CocoaError where failure.code == .fileNoSuchFile {
            return
        } catch {
            Logger().error(
                "Could not remove a temporary share file: \(error.localizedDescription, privacy: .private)"
            )
        }
    }
}
