#if os(iOS)
    import SwiftUI
    import TaskNotesKit
    import UIKit

    /// Multi-line auto-growing UITextView that never clips long titles and resolves token taps
    /// using the text layout's native character positions (supporting RTL and emoji).
    internal final class AutoGrowingCaptureTextView: UITextView {
        let placeholderLabel = UILabel()

        override init(frame: CGRect, textContainer: NSTextContainer?) {
            super.init(frame: frame, textContainer: textContainer)
            configure()
        }

        required init?(coder: NSCoder) {
            super.init(coder: coder)
            configure()
        }

        private func configure() {
            isScrollEnabled = false
            backgroundColor = .clear
            textContainer.lineFragmentPadding = 0
            textContainerInset = UIEdgeInsets(top: 6, left: 0, bottom: 6, right: 0)
            returnKeyType = .done
            autocorrectionType = .no
            tintColor = UIColor(FacetNativeStyle.brand)
            font = .preferredFont(forTextStyle: .title3)
            textColor = .label
            adjustsFontForContentSizeCategory = true
            setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            accessibilityIdentifier = AccessibilityIdentifier.QuickAdd.field
            accessibilityLabel = "Task name"

            placeholderLabel.text = "Task name"
            placeholderLabel.font = .preferredFont(forTextStyle: .title3)
            placeholderLabel.adjustsFontForContentSizeCategory = true
            placeholderLabel.textColor = .placeholderText
            placeholderLabel.numberOfLines = 1
            placeholderLabel.isAccessibilityElement = false
            placeholderLabel.translatesAutoresizingMaskIntoConstraints = false
            addSubview(placeholderLabel)
            NSLayoutConstraint.activate([
                placeholderLabel.topAnchor.constraint(equalTo: topAnchor, constant: 6),
                placeholderLabel.leadingAnchor.constraint(equalTo: leadingAnchor),
                placeholderLabel.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor),
            ])
        }

        func updatePlaceholderVisibility() {
            placeholderLabel.isHidden = !text.isEmpty
        }
    }

    internal struct FacetCaptureTitleField: UIViewRepresentable {
        @Binding var text: String
        let tokens: [FacetCaptureToken]
        let focusRequest: Int
        let makeLiteral: (FacetCaptureToken) -> Void
        let submit: () -> Void

        func makeCoordinator() -> Coordinator { Coordinator(self) }

        func makeUIView(context: Context) -> AutoGrowingCaptureTextView {
            let textView = AutoGrowingCaptureTextView()
            textView.delegate = context.coordinator
            let tap = UITapGestureRecognizer(
                target: context.coordinator, action: #selector(Coordinator.tapped(_:)))
            tap.cancelsTouchesInView = false
            tap.delegate = context.coordinator
            textView.addGestureRecognizer(tap)
            return textView
        }

        func sizeThatFits(
            _ proposal: ProposedViewSize,
            uiView: AutoGrowingCaptureTextView,
            context: Context
        ) -> CGSize? {
            let proposedWidth = proposal.width ?? uiView.bounds.width
            let width = proposedWidth > 0 ? proposedWidth : 320
            let fitting = uiView.sizeThatFits(
                CGSize(width: width, height: CGFloat.greatestFiniteMagnitude)
            )
            return CGSize(width: width, height: max(38, ceil(fitting.height)))
        }

        func updateUIView(_ textView: AutoGrowingCaptureTextView, context: Context) {
            let coordinator = context.coordinator
            coordinator.parent = self
            let textChangedExternally = textView.text != text && textView.markedTextRange == nil
            if coordinator.focusRequest != focusRequest {
                coordinator.focusRequest = focusRequest
                if text.isEmpty {
                    textView.text = ""
                    coordinator.styledTokens = []
                    textView.updatePlaceholderVisibility()
                }
                _Concurrency.Task { @MainActor [weak textView] in
                    textView?.becomeFirstResponder()
                }
            }
            if textChangedExternally {
                textView.text = text
                coordinator.styledTokens = []
            }
            textView.updatePlaceholderVisibility()
            guard textView.markedTextRange == nil, textView.text == text,
                textChangedExternally || coordinator.styledTokens != tokens
            else { return }
            coordinator.styledTokens = tokens
            let base: [NSAttributedString.Key: Any] = [
                .font: UIFont.preferredFont(forTextStyle: .title3),
                .foregroundColor: UIColor.label,
            ]
            let styled = NSMutableAttributedString(string: text, attributes: base)
            let accent = UIColor(FacetNativeStyle.brand)
            for token in tokens {
                guard NSMaxRange(token.range) <= styled.length else { continue }
                styled.addAttributes(
                    [
                        .foregroundColor: accent,
                        .backgroundColor: accent.withAlphaComponent(0.14),
                    ], range: token.range)
            }
            if textView.attributedText != styled {
                let selection = textView.selectedRange
                textView.attributedText = styled
                textView.typingAttributes = base
                let clampedLoc = min(selection.location, styled.length)
                let clampedLen = min(selection.length, max(0, styled.length - clampedLoc))
                textView.selectedRange = NSRange(location: clampedLoc, length: clampedLen)
            }
            textView.updatePlaceholderVisibility()
            textView.invalidateIntrinsicContentSize()
        }

        @MainActor
        final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
            var parent: FacetCaptureTitleField
            var focusRequest: Int?
            var styledTokens: [FacetCaptureToken] = []
            init(_ parent: FacetCaptureTitleField) { self.parent = parent }

            func textViewDidChange(_ textView: UITextView) {
                parent.text = textView.text ?? ""
                if let captureView = textView as? AutoGrowingCaptureTextView {
                    captureView.updatePlaceholderVisibility()
                }
                textView.invalidateIntrinsicContentSize()
            }

            func textView(
                _ textView: UITextView,
                shouldChangeTextIn range: NSRange,
                replacementText text: String
            ) -> Bool {
                if text == "\n" {
                    parent.submit()
                    return false
                }
                return true
            }

            func gestureRecognizer(
                _ gestureRecognizer: UIGestureRecognizer,
                shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
            ) -> Bool { true }

            @objc func tapped(_ gesture: UITapGestureRecognizer) {
                guard let textView = gesture.view as? UITextView,
                    let position = textView.closestPosition(to: gesture.location(in: textView))
                else { return }
                let offset = textView.offset(from: textView.beginningOfDocument, to: position)
                if let token = parent.tokens.first(where: { NSLocationInRange(offset, $0.range) }) {
                    parent.makeLiteral(token)
                }
            }
        }
    }
#elseif os(macOS)
    import AppKit
    import SwiftUI
    import TaskNotesKit

    internal struct FacetCaptureTitleField: NSViewRepresentable {
        @Binding var text: String
        let tokens: [FacetCaptureToken]
        let focusRequest: Int
        let makeLiteral: (FacetCaptureToken) -> Void
        let submit: () -> Void

        func makeCoordinator() -> Coordinator { Coordinator(self) }

        func makeNSView(context: Context) -> NSTextField {
            let field = NSTextField()
            field.placeholderString = "Task name"
            field.font = .preferredFont(forTextStyle: .title3)
            field.isBordered = false
            field.drawsBackground = false
            field.focusRingType = .none
            field.delegate = context.coordinator
            field.setAccessibilityIdentifier(AccessibilityIdentifier.QuickAdd.field)
            field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            return field
        }

        func updateNSView(_ field: NSTextField, context: Context) {
            let coordinator = context.coordinator
            coordinator.parent = self
            if coordinator.focusRequest != focusRequest {
                coordinator.focusRequest = focusRequest
                _Concurrency.Task { @MainActor [weak field] in
                    // AppKit owns the window of this main-thread attached control.
                    if let field { _ = unsafe field.window?.makeFirstResponder(field) }
                }
            }
            if field.stringValue != text { field.stringValue = text }
            if let editor = field.currentEditor() as? NSTextView {
                coordinator.highlight(in: editor)
            }
        }

        @MainActor
        final class Coordinator: NSObject, NSTextFieldDelegate {
            var parent: FacetCaptureTitleField
            var focusRequest: Int?
            private weak var activeEditor: NSTextView?
            private lazy var click = NSClickGestureRecognizer(
                target: self, action: #selector(clicked(_:)))

            init(_ parent: FacetCaptureTitleField) { self.parent = parent }

            func controlTextDidBeginEditing(_ notification: Notification) {
                guard let field = notification.object as? NSTextField,
                    let editor = field.currentEditor() as? NSTextView
                else { return }
                activeEditor = editor
                click.delaysPrimaryMouseButtonEvents = false
                editor.addGestureRecognizer(click)
                highlight(in: editor)
            }
            func controlTextDidChange(_ notification: Notification) {
                if let field = notification.object as? NSTextField {
                    parent.text = field.stringValue
                }
            }
            func controlTextDidEndEditing(_ notification: Notification) {
                if let editor = activeEditor {
                    editor.removeGestureRecognizer(click)
                    let range = NSRange(location: 0, length: editor.string.utf16.count)
                    // The field editor owns its text system throughout this synchronous callback.
                    unsafe editor.layoutManager?.removeTemporaryAttribute(
                        .backgroundColor, forCharacterRange: range)
                }
                activeEditor = nil
            }
            func control(
                _ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector
            ) -> Bool {
                guard commandSelector == #selector(NSResponder.insertNewline(_:)) else {
                    return false
                }
                parent.submit()
                return true
            }
            func highlight(in editor: NSTextView) {
                guard !editor.hasMarkedText(), editor.string == parent.text,
                    let layout = unsafe editor.layoutManager
                else { return }
                let entire = NSRange(location: 0, length: editor.string.utf16.count)
                layout.removeTemporaryAttribute(.backgroundColor, forCharacterRange: entire)
                for token in parent.tokens {
                    layout.addTemporaryAttribute(
                        .backgroundColor,
                        value: NSColor(FacetNativeStyle.brand).withAlphaComponent(0.16),
                        forCharacterRange: token.range)
                }
            }
            @objc private func clicked(_ gesture: NSClickGestureRecognizer) {
                guard let editor = activeEditor else { return }
                let offset = editor.characterIndexForInsertion(at: gesture.location(in: editor))
                if let token = parent.tokens.first(where: { NSLocationInRange(offset, $0.range) }) {
                    parent.makeLiteral(token)
                }
            }
        }
    }
#endif
