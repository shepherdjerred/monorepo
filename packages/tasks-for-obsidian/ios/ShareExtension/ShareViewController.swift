import SwiftUI
import TaskNotesKit
import UIKit

@objc(ShareViewController)
final class ShareViewController: UIViewController {
    private let captureModel = ShareCaptureModel()

    override func viewDidLoad() {
        super.viewDidLoad()
        TaskNotesErrorReporting.start(component: "ios-share-extension")

        let rootView = ShareExtensionView(
            model: captureModel,
            onCancel: { [weak self] in
                self?.extensionContext?.cancelRequest(
                    withError: ShareExtensionError.cancelled
                )
            },
            onComplete: { [weak self] in
                self?.extensionContext?.completeRequest(returningItems: nil)
            }
        )
        let host = UIHostingController(rootView: rootView)
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        host.didMove(toParent: self)

        let inputItems =
            (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        _Concurrency.Task { @MainActor [weak self] in
            let payload = await SharePayloadExtractor.extract(from: inputItems)
            self?.captureModel.apply(payload)
        }
    }
}

private enum ShareExtensionError: Error {
    case cancelled
}
