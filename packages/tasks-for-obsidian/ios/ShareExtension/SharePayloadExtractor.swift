import Foundation
import UniformTypeIdentifiers

internal struct SharedCapturePayload: Sendable, Equatable {
    let title: String
    let notes: String
}

internal enum SharePayloadExtractor {
    static func extract(from items: [NSExtensionItem]) async -> SharedCapturePayload {
        var foundTitle: String?
        var foundURL: URL?
        var foundText: String?

        for item in items {
            if let attributed = item.attributedTitle?.string.trimmingCharacters(
                in: .whitespacesAndNewlines),
                !attributed.isEmpty,
                foundTitle == nil
            {
                foundTitle = attributed
            }
            if let content = item.attributedContentText?.string.trimmingCharacters(
                in: .whitespacesAndNewlines),
                !content.isEmpty,
                foundText == nil
            {
                foundText = content
            }

            for provider in item.attachments ?? [] {
                if foundURL == nil,
                    provider.hasItemConformingToTypeIdentifier(UTType.url.identifier)
                {
                    foundURL = await loadURL(from: provider)
                }
                if foundText == nil,
                    provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)
                {
                    foundText = await loadText(from: provider)
                }
            }
        }

        return compose(title: foundTitle, text: foundText, url: foundURL)
    }

    static func compose(title: String?, text: String?, url: URL?) -> SharedCapturePayload {
        let cleanTitle = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let cleanText = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let urlString = url?.absoluteString ?? ""

        if !cleanTitle.isEmpty {
            let noteParts = [cleanText, urlString].filter { !$0.isEmpty && $0 != cleanTitle }
            return SharedCapturePayload(title: cleanTitle, notes: noteParts.joined(separator: "\n"))
        }

        if !cleanText.isEmpty {
            let lines = cleanText.split(
                omittingEmptySubsequences: true, whereSeparator: \.isNewline
            ).map(String.init)
            let primary = lines.first ?? cleanText
            var remainder = Array(lines.dropFirst())
            if !urlString.isEmpty && !cleanText.contains(urlString) {
                remainder.append(urlString)
            }
            return SharedCapturePayload(title: primary, notes: remainder.joined(separator: "\n"))
        }

        if let url {
            let hostTitle = url.host ?? url.absoluteString
            return SharedCapturePayload(title: hostTitle, notes: url.absoluteString)
        }

        return SharedCapturePayload(title: "", notes: "")
    }

    private static func loadURL(from provider: NSItemProvider) async -> URL? {
        await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { item, _ in
                if let url = item as? URL {
                    continuation.resume(returning: url)
                } else if let str = item as? String, let parsed = URL(string: str) {
                    continuation.resume(returning: parsed)
                } else {
                    continuation.resume(returning: nil)
                }
            }
        }
    }

    private static func loadText(from provider: NSItemProvider) async -> String? {
        await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) {
                item, _ in
                if let str = item as? String {
                    continuation.resume(returning: str)
                } else if let attr = item as? NSAttributedString {
                    continuation.resume(returning: attr.string)
                } else {
                    continuation.resume(returning: nil)
                }
            }
        }
    }
}
