import UIKit
import UniformTypeIdentifiers

enum SharedItems {
    @MainActor
    static func read(_ items: [NSExtensionItem], in directory: URL) async throws -> ShareDraft {
        var draft = ShareDraft()
        var text: [String] = []
        for item in items {
            if let title = item.attributedContentText?.string, !title.isEmpty { text.append(title) }
            for provider in item.attachments ?? [] {
                try Task.checkCancellation()
                if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                    let url = try await readURL(provider)
                    draft.files.append(try await copyFileURL(url, directory: directory))
                } else if let value = try await sharedText(provider) {
                    if !text.contains(value) { text.append(value) }
                } else {
                    draft.files.append(try await readFile(provider, directory: directory))
                }
                if draft.files.reduce(0, { $0 + $1.bytes }) > ShareDraft.maxBytes {
                    throw IrisError.share("Choose up to 100 MB of files.")
                }
            }
        }
        draft.text = text.joined(separator: "\n\n")
        guard !draft.text.isEmpty || !draft.files.isEmpty else {
            throw IrisError.share("No supported items to share.")
        }
        return draft
    }

    @MainActor
    private static func sharedText(_ provider: NSItemProvider) async throws -> String? {
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
            let url = try await readURL(provider)
            guard ["http", "https"].contains(url.scheme) else {
                throw IrisError.share("Choose an HTTP or HTTPS link.")
            }
            return url.absoluteString
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
            return try await readText(provider)
        }
        return nil
    }

    private static func copyFileURL(_ url: URL, directory: URL) async throws -> SharedFile {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        return try copy(url, into: directory, suggestedName: nil)
    }

    @MainActor
    private static func readURL(_ provider: NSItemProvider) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            provider.loadObject(ofClass: NSURL.self) { value, error in
                guard let url = value as? URL else {
                    continuation.resume(
                        throwing: error ?? IrisError.share("Couldn’t read the link."))
                    return
                }
                continuation.resume(returning: url)
            }
        }
    }

    @MainActor
    private static func readText(_ provider: NSItemProvider) async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            provider.loadObject(ofClass: NSString.self) { value, error in
                guard let text = value as? String else {
                    continuation.resume(
                        throwing: error ?? IrisError.share("Couldn’t read the text."))
                    return
                }
                continuation.resume(returning: text)
            }
        }
    }

    @MainActor
    private static func readFile(_ provider: NSItemProvider, directory: URL) async throws
        -> SharedFile
    {
        let types = provider.registeredContentTypes.filter { $0.conforms(to: .data) }
        guard let type = types.first(where: { $0.preferredMIMEType != nil }) ?? types.first else {
            throw IrisError.share("Iris can’t read this type of item.")
        }
        let suggestedName = provider.suggestedName
        return try await withCheckedThrowingContinuation { continuation in
            provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { source, error in
                guard let source else {
                    continuation.resume(
                        throwing: error ?? IrisError.share("Couldn’t load the file."))
                    return
                }
                // The item provider deletes its temporary file when this callback returns.
                continuation.resume(
                    with: Result {
                        try copy(source, into: directory, suggestedName: suggestedName, type: type)
                    })
            }
        }
    }

    private static func copy(
        _ source: URL, into directory: URL, suggestedName: String?, type: UTType? = nil
    ) throws -> SharedFile {
        let properties = try source.resourceValues(forKeys: [
            .fileSizeKey, .isRegularFileKey, .contentTypeKey,
        ])
        guard source.isFileURL, properties.isRegularFile == true,
            let bytes = properties.fileSize, (1...ShareDraft.maxFileBytes).contains(bytes)
        else {
            throw IrisError.share("Choose nonempty files up to 50 MB.")
        }
        let format = type ?? properties.contentType
        let target = directory.appending(path: UUID().uuidString)
        var name = suggestedName ?? source.lastPathComponent
        if (name as NSString).pathExtension.isEmpty, let suffix = format?.preferredFilenameExtension
        {
            name += ".\(suffix)"
        }
        try FileManager.default.copyItem(at: source, to: target)
        let mediaType = format?.preferredMIMEType ?? "application/octet-stream"
        return SharedFile(url: target, name: name, mediaType: mediaType, bytes: bytes)
    }
}
