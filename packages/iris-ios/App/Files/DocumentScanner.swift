import AVFoundation
import VisionKit

struct ScannedAttachment: Decodable {
    let blobRef: String
    let name: String
    let mediaType: String
    let sizeBytes: Int

    var bridgeValue: [String: Any] {
        ["blobRef": blobRef, "name": name, "mediaType": mediaType, "sizeBytes": sizeBytes]
    }
}

@MainActor
final class DocumentScanner: NSObject, @MainActor VNDocumentCameraViewControllerDelegate {
    static var isSupported: Bool { VNDocumentCameraViewController.isSupported }
    private struct Capture {
        let file: URL
        let continuation: CheckedContinuation<Bool, Error>
    }

    private var capture: Capture?
    private static let filename = "Document scan.pdf"

    func stage(in sessionID: String, from presenter: UIViewController) async throws
        -> ScannedAttachment?
    {
        guard Self.isSupported else {
            throw IrisError.share("Document scanning is unavailable on this device.")
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            break
        case .notDetermined:
            guard await AVCaptureDevice.requestAccess(for: .video) else {
                throw Self.cameraAccessError
            }
        case .denied, .restricted:
            throw Self.cameraAccessError
        @unknown default:
            throw Self.cameraAccessError
        }
        guard presenter.viewIfLoaded?.window != nil, presenter.presentedViewController == nil else {
            throw IrisError.share("Close the current sheet and try scanning again.")
        }
        let directory = FileManager.default.temporaryDirectory.appending(
            path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(
            at: directory, withIntermediateDirectories: false,
            attributes: [.protectionKey: FileProtectionType.complete])
        defer { ShareDraft.cleanUp(directory) }
        let file = directory.appending(path: Self.filename)
        guard try await takeScan(from: presenter, writingTo: file) else { return nil }
        return try await upload(file, in: sessionID)
    }

    private static var cameraAccessError: IrisError {
        .share("Allow camera access for Iris in Settings to scan a document.")
    }

    private func takeScan(from presenter: UIViewController, writingTo file: URL) async throws
        -> Bool
    {
        try await withCheckedThrowingContinuation { continuation in
            capture = Capture(file: file, continuation: continuation)
            let camera = VNDocumentCameraViewController()
            camera.delegate = self
            camera.isModalInPresentation = true
            presenter.present(camera, animated: true)
        }
    }

    func documentCameraViewController(
        _ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan
    ) {
        guard let capture else { return }
        do {
            try write(scan, to: capture.file)
            complete(controller, with: .success(true))
        } catch {
            complete(controller, with: .failure(error))
        }
    }

    func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
        complete(controller, with: .success(false))
    }

    func documentCameraViewController(
        _ controller: VNDocumentCameraViewController, didFailWithError error: Error
    ) {
        complete(controller, with: .failure(error))
    }

    private func complete(
        _ controller: VNDocumentCameraViewController,
        with outcome: Result<Bool, Error>
    ) {
        guard let capture else { return }
        self.capture = nil
        controller.dismiss(animated: true) { capture.continuation.resume(with: outcome) }
    }

    private func write(_ scan: VNDocumentCameraScan, to file: URL) throws {
        guard scan.pageCount > 0 else { throw IrisError.share("The scan has no pages.") }
        let portrait = CGRect(x: 0, y: 0, width: 612, height: 792)
        let landscape = CGRect(x: 0, y: 0, width: 792, height: 612)
        try UIGraphicsPDFRenderer(bounds: portrait).writePDF(to: file) { renderer in
            for index in 0..<scan.pageCount {
                autoreleasepool {
                    let image = scan.imageOfPage(at: index)
                    let page = image.size.width > image.size.height ? landscape : portrait
                    renderer.beginPage(withBounds: page, pageInfo: [:])
                    let content = AVMakeRect(aspectRatio: image.size, insideRect: page)
                    image.draw(in: content)
                }
            }
        }
        let bytes = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard (1...ShareDraft.maxFileBytes).contains(bytes) else {
            throw IrisError.share("Scan fewer pages so the PDF is under 50 MB.")
        }
    }

    private func upload(_ file: URL, in sessionID: String) async throws -> ScannedAttachment {
        let url = IrisServer.current.root.appending(path: "api/uploads")
            .appending(queryItems: [URLQueryItem(name: "sessionId", value: sessionID)])
        var request = URLRequest(url: url, timeoutInterval: 25)
        request.httpMethod = "POST"
        request.setValue("application/pdf", forHTTPHeaderField: "Content-Type")
        request.setValue(Self.filename, forHTTPHeaderField: "X-Iris-Filename")
        let response = try await IrisClient.nativeUpload(for: request, fromFile: file)
        let scanned: ScannedAttachment = try IrisClient.decode(response)
        guard scanned.blobRef.hasPrefix("attachments/"), scanned.mediaType == "application/pdf",
            (1...ShareDraft.maxFileBytes).contains(scanned.sizeBytes)
        else {
            throw IrisError.invalidResponse
        }
        return scanned
    }
}
