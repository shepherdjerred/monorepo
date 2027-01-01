import QuickLook
import UniformTypeIdentifiers

@MainActor
final class DownloadPresentation: NSObject, QLPreviewControllerDataSource,
    @MainActor QLPreviewControllerDelegate
{
    private struct FileToPresent {
        let url: URL
        weak var source: UIViewController?
    }

    private var pending: [FileToPresent] = []
    private var current: FileToPresent?

    func show(_ destination: URL, from source: UIViewController) {
        pending.append(FileToPresent(url: destination, source: source))
        showNext()
    }

    private func showNext() {
        guard current == nil else { return }
        while !pending.isEmpty {
            let file = pending.removeFirst()
            guard let source = file.source, source.viewIfLoaded?.window != nil else {
                ShareDraft.cleanUp(file.url.deletingLastPathComponent())
                continue
            }
            current = file
            let presenter = Self.frontmost(source)
            if Self.canPreview(file.url) {
                let preview = QLPreviewController()
                preview.dataSource = self
                preview.delegate = self
                presenter.present(preview, animated: true)
            } else {
                let share = UIActivityViewController(
                    activityItems: [file.url], applicationActivities: nil)
                share.popoverPresentationController?.sourceView = presenter.view
                share.completionWithItemsHandler = { [weak self] _, _, _, _ in self?.finish() }
                presenter.present(share, animated: true)
            }
            return
        }
    }

    private static func canPreview(_ file: URL) -> Bool {
        guard let type = UTType(filenameExtension: file.pathExtension) else { return false }
        return (type.conforms(to: .pdf) || type.conforms(to: .image))
            && QLPreviewController.canPreview(file as NSURL)
    }

    private static func frontmost(_ source: UIViewController) -> UIViewController {
        var controller = source
        while let top = controller.presentedViewController, !top.isBeingDismissed {
            controller = top
        }
        return controller
    }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { current == nil ? 0 : 1 }

    func previewController(
        _ controller: QLPreviewController, previewItemAt index: Int
    ) -> QLPreviewItem {
        guard let current, index == 0 else {
            preconditionFailure("Quick Look requested an unavailable download.")
        }
        return current.url as NSURL
    }

    func previewControllerDidDismiss(_ controller: QLPreviewController) { finish() }

    private func finish() {
        guard let current else { return }
        ShareDraft.cleanUp(current.url.deletingLastPathComponent())
        self.current = nil
        showNext()
    }
}
