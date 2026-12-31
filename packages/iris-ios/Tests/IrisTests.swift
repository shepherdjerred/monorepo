import Foundation
import Testing

struct IrisTests {
    @Test
    func trustNeedsExactOriginAndPage() throws {
        let server = IrisServer.live
        let root = server.root
        let host = try #require(root.host)
        #expect(server.isPage(root))
        #expect(server.isPage(root.appending(path: "c/topic-demo")))
        #expect(!server.isPage(root.appending(path: "api/attachments/file")))
        #expect(!server.allows(scheme: "http", host: host, port: 443))
        #expect(!server.allows(scheme: "https", host: "\(host).example.com", port: 443))
        #expect(!server.allows(scheme: "https", host: host, port: 8445))
        #expect(server.allows(scheme: "https", host: host, port: 0))
        #expect(server.allows(scheme: "https", host: host, port: 443))
        #expect(server.externalURL(URL(filePath: "/test")) == nil)
    }

    @Test
    func vaultOpensInBrowserWithoutPopupMode() throws {
        let server = IrisServer.live
        var components = try #require(
            URLComponents(url: server.root, resolvingAgainstBaseURL: false))
        components.port = 8445
        components.queryItems = [
            URLQueryItem(name: "id", value: "42"), URLQueryItem(name: "popup", value: "1"),
        ]
        let vault = try #require(components.url)
        #expect(!server.contains(vault))
        #expect(server.externalURL(vault)?.query == "id=42")
    }

    @Test
    func rejectInvalidBridgeMessages() {
        #expect(BridgeAction(body: ["version": 1, "type": "haptic"]) == .haptic)
        #expect(BridgeAction(body: ["version": 2, "type": "enablePush"]) == nil)
        #expect(BridgeAction(body: ["version": true, "type": "enablePush"]) == nil)
        #expect(BridgeAction(body: ["version": 1, "type": "arbitrary"]) == nil)
        #expect(BridgeAction(body: ["type": "ready"]) == nil)
    }

    @Test
    func notificationRoutes() throws {
        let home = try #require(NotificationRoute(["sessionId": "home", "kind": "test"]))
        #expect(home.url(on: .live) == IrisServer.live.root)
        let route = try #require(
            NotificationRoute(["sessionId": "topic-example", "kind": "approval"]))
        #expect(route.url(on: .live).path == "/c/topic-example")
        #expect(route.url(on: .live).query == "irisApproval=1")
        #expect(NotificationRoute(["sessionId": "topic-../api", "kind": "plan"]) == nil)
        #expect(NotificationRoute(["sessionId": "topic-example", "kind": "unknown"]) == nil)
    }

    @Test
    func multipartPreservesTextAndFileBytes() throws {
        let directory = FileManager.default.temporaryDirectory.appending(
            path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        defer { ShareDraft.cleanUp(directory) }
        let file = directory.appending(path: "file")
        let body = directory.appending(path: "upload")
        try Data("sample".utf8).write(to: file)
        let attachment = SharedFile(
            url: file, name: "a\"\r\nb.pdf", mediaType: "application/pdf", bytes: 6)
        let draft = ShareDraft(
            destination: "home", text: "Résumé", steerStreamID: "running",
            files: [attachment, attachment])
        try draft.encode(to: body, boundary: "boundary")
        let result = try String(contentsOf: body, encoding: .utf8)
        #expect(result.contains(draft.shareID.uuidString))
        #expect(result.contains("name=\"steerStreamId\"\r\n\r\nrunning"))
        #expect(result.contains("name=\"text\"\r\n\r\nRésumé"))
        #expect(result.contains("filename=\"a___b.pdf\""))
        #expect(result.components(separatedBy: "name=\"files\"").count == 3)
        #expect(result.hasSuffix("sample\r\n--boundary--\r\n"))
    }

    @Test
    @MainActor
    func readsSharedTextAndLink() async throws {
        let link = IrisServer.live.root
        let item = NSExtensionItem()
        item.attachments = [
            NSItemProvider(object: "Sample text" as NSString),
            NSItemProvider(object: link as NSURL),
        ]
        let draft = try await SharedItems.read([item], in: FileManager.default.temporaryDirectory)
        #expect(draft.text == "Sample text\n\n\(link.absoluteString)")
        #expect(draft.files.isEmpty)
    }

    @Test
    func shareRequiresContentWithinLimits() {
        let oversized = SharedFile(
            url: URL(filePath: "/a"), name: "a", mediaType: "image/png",
            bytes: ShareDraft.maxFileBytes + 1)
        let largest = SharedFile(
            url: URL(filePath: "/b"), name: "b", mediaType: "image/heic",
            bytes: ShareDraft.maxFileBytes)
        #expect(ShareDraft(text: "  ").validation != nil)
        #expect(ShareDraft(text: String(repeating: "é", count: 600_000)).validation != nil)
        #expect(ShareDraft(files: [oversized]).validation != nil)
        #expect(ShareDraft(files: [largest, largest]).validation == nil)
        #expect(ShareDraft(files: [largest, largest, largest]).validation != nil)
        #expect(ShareDraft(text: "Hello").validation == nil)
    }
}
