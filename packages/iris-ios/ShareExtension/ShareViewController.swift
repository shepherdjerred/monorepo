import SwiftUI

@objc(IrisShareViewController)
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        guard let context = extensionContext else { preconditionFailure("Missing share context") }
        let items = context.inputItems.compactMap { $0 as? NSExtensionItem }
        let editor = ShareEditor { directory in
            try await SharedItems.read(items, in: directory)
        } finish: { [weak context] in
            context?.completeRequest(returningItems: nil)
        }
        let host = UIHostingController(rootView: ShareComposer(editor: editor))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }
}
