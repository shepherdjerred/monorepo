import Foundation
public import SwiftUI
import TaskNotesKit

/// Todoist-style Quick Add view shared across the macOS floating panel and capture sheets.
public struct FacetCaptureForm: View {
    internal let store: FacetStore
    internal let windowModel: FacetWindowModel
    internal let focusRequest: Int
    internal let retainedPanel: Bool
    internal let close: () -> Void
    internal let expandedChanged: ((Bool) -> Void)?

    @State internal var draft = FacetCaptureDraft()
    @State internal var keyboardRequest = 0
    @State private var contentHeight: CGFloat = 210
    @State internal var pendingSave: FacetPendingCapture?
    @State internal var saving = false
    @State internal var saveError: String?
    @State private var lastCaptureReceipt: String?
    @State internal var showingDeadlinePopover = false
    @State internal var showingLabelsPopover = false
    @State internal var deadlinePickerDate = Date.now
    @Environment(\.dynamicTypeSize) private var textSize

    private var stackControls: Bool {
        #if os(iOS)
            textSize.isAccessibilitySize
        #else
            false
        #endif
    }

    private var controlsLayout: AnyLayout {
        stackControls
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
            : AnyLayout(HStackLayout(spacing: 12))
    }

    public init(
        store: FacetStore,
        windowModel: FacetWindowModel? = nil,
        focusRequest: Int = 0,
        retainedPanel: Bool = false,
        close: @escaping () -> Void,
        expandedChanged: ((Bool) -> Void)? = nil
    ) {
        self.store = store
        self.windowModel = windowModel ?? store.defaultWindowModel
        self.focusRequest = focusRequest
        self.retainedPanel = retainedPanel
        self.close = close
        self.expandedChanged = expandedChanged
    }

    internal var parsedPreview: FacetParsedCapture {
        FacetQuickCaptureParser.parse(
            draft.rawInput,
            projects: store.activeProjects,
            sections: store.activeSections,
            labels: store.activeLabels,
            defaultProjectId: draft.selectedProjectOverride.isEmpty
                ? windowModel.defaultProjectId(for: windowModel.captureDestination)
                : draft.selectedProjectOverride,
            calendar: store.calendar,
            defaultDueDate: draft.overrideDueDate
                ?? windowModel.defaultDueDate(for: windowModel.captureDestination),
            literalTokens: draft.literalTokens
        )
    }

    public var body: some View {
        #if os(iOS)
            ScrollView {
                mobileFormContent.onGeometryChange(for: CGFloat.self) {
                    ceil($0.size.height)
                } action: { height in
                    if height > 0 { contentHeight = height }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .presentationDetents([.height(contentHeight + 8)])
        #else
            desktopFormContent
        #endif
    }

    #if os(iOS)
        private var mobileFormContent: some View {
            let preview = parsedPreview
            return VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("Quick Add").font(.headline)
                    Spacer()
                    Button("Done") {
                        resetDraft()
                        close()
                    }
                    .disabled(saving)
                    .accessibilityIdentifier("facet.quickAdd.close")
                    .keyboardShortcut(.cancelAction)
                }
                FacetCaptureTitleField(
                    text: $draft.rawInput, tokens: preview.tokens, focusRequest: keyboardRequest,
                    makeLiteral: { draft.literalTokens.insert($0) }, submit: submitTask
                )
                .fixedSize(horizontal: false, vertical: true)
                .frame(minHeight: 46)
                .disabled(saveError != nil)

                if !preview.chips.isEmpty {
                    parsedChipsStrip(preview.chips)
                }

                if !preview.tokens.isEmpty || !draft.literalTokens.isEmpty {
                    tokenCorrectionMenu(preview: preview)
                }

                if draft.showDetails {
                    mobileDetailsSection
                }

                Divider()

                controlsLayout {
                    Button(draft.showDetails ? "Hide Options" : "Options…") {
                        draft.showDetails.toggle()
                        expandedChanged?(draft.showDetails)
                    }
                    .buttonStyle(.borderless)
                    .font(.caption)

                    if !stackControls { Spacer() }

                    Button(action: submitTask) {
                        Label(saveError == nil ? "Add Task" : "Retry save", systemImage: "arrow.up")
                            .frame(maxWidth: stackControls ? .infinity : nil)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(FacetNativeStyle.actionFill)
                    .disabled((pendingSave == nil && preview.isEmpty) || saving)
                    .keyboardShortcut(.defaultAction)
                }
                if let saveError { Text(saveError).font(.caption).foregroundStyle(.red) }
                if let lastCaptureReceipt, lastCaptureReceipt == store.toastReceiptID {
                    FacetUndoNotice(store: store)
                }
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .topLeading)
            .tint(FacetNativeStyle.brand)
            .onAppear { applyPendingCaptureText() }
            .onDisappear {
                if !retainedPanel {
                    windowModel.captureSectionId = nil
                    windowModel.captureDestination = nil
                }
            }
            .onChange(of: windowModel.pendingCaptureText) { applyPendingCaptureText() }
            .onChange(of: draft.rawInput) { old, new in
                draft.literalTokens = FacetCaptureToken.reposition(
                    draft.literalTokens, afterEditing: old, to: new)
            }
            .onChange(of: focusRequest) { keyboardRequest += 1 }
        }

        private var mobileDetailsSection: some View {
            VStack(alignment: .leading, spacing: 10) {
                TextField(
                    "Description (Markdown supported)", text: $draft.descriptionText,
                    axis: .vertical
                )
                .lineLimit(2...5)
                .textFieldStyle(.roundedBorder)

                controlsLayout {
                    Picker("Project", selection: $draft.selectedProjectOverride) {
                        Text("Auto (from input or view)").tag("")
                        ForEach(store.activeProjects) { project in
                            Text(project.name).tag(project.id)
                        }
                    }
                    .frame(maxWidth: stackControls ? .infinity : 220, alignment: .leading)

                    Picker("Priority", selection: $draft.selectedPriorityOverride) {
                        Text("Auto").tag("")
                        ForEach(Priority.allCases, id: \.self) { level in
                            Text(FacetNativeStyle.priorityTitle(level)).tag(level.rawValue)
                        }
                    }
                    .frame(maxWidth: stackControls ? .infinity : 140, alignment: .leading)
                }
            }
        }
    #endif

    internal func parsedChipsStrip(_ chips: [FacetCaptureChip]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(Array(chips.enumerated()), id: \.offset) { _, chip in
                    HStack(spacing: 4) {
                        Image(systemName: iconName(for: chip.kind))
                        Text(Self.chipDisplayText(for: chip))
                    }
                    .font(.caption.weight(.medium))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(.quaternary, in: .capsule)
                    .accessibilityIdentifier(
                        AccessibilityIdentifier.QuickAdd.mark(chip.text))
                }
            }
        }
        .accessibilityIdentifier(AccessibilityIdentifier.QuickAdd.preview)
    }
}

extension FacetCaptureForm {
    internal func tokenCorrectionMenu(preview: FacetParsedCapture) -> some View {
        Menu("Edit recognized words") {
            ForEach(preview.tokens, id: \.self) { token in
                Button("Keep “\(token.text)” in title") {
                    draft.literalTokens.insert(token)
                }
            }
            ForEach(
                draft.literalTokens.sorted { $0.range.location < $1.range.location },
                id: \.self
            ) { token in
                Button("Recognize “\(token.text)”") { draft.literalTokens.remove(token) }
            }
        }
        .font(.caption)
        .accessibilityIdentifier("facet.quickAdd.editTokens")
    }

    internal func submitTask() {
        guard !saving else { return }
        if pendingSave == nil {
            let parsed = parsedPreview
            guard !parsed.isEmpty,
                store.createQuickTask(
                    rawInput: draft.rawInput,
                    description: draft.descriptionText,
                    overrideProjectId: draft.selectedProjectOverride.isEmpty
                        ? nil : draft.selectedProjectOverride,
                    overrideSectionId: windowModel.captureSectionId,
                    overridePriority: Priority(rawValue: draft.selectedPriorityOverride),
                    overrideDueDate: draft.overrideDueDate,
                    overrideDeadline: draft.overrideDeadline,
                    overrideLabelIds: Array(draft.selectedLabelIds),
                    prepared: parsed,
                    windowModel: windowModel
                ) != nil
            else { return }
            pendingSave = FacetPendingCapture(draft: draft, receipt: store.toastReceiptID)
        }
        guard let submission = pendingSave else { return }
        saving = true
        _Concurrency.Task { @MainActor in
            defer { saving = false }
            do {
                try await store.localStore.flushPersistence()
                pendingSave = nil
                saveError = nil
                lastCaptureReceipt = submission.receipt
                guard draft == submission.draft else { return }
                resetDraft()
                #if os(iOS)
                    keyboardRequest += 1
                #else
                    close()
                #endif
            } catch {
                saveError = error.localizedDescription
            }
        }
    }

    internal func resetDraft() {
        if draft.showDetails { expandedChanged?(false) }
        draft = FacetCaptureDraft()
        pendingSave = nil
        saveError = nil
    }
}

internal struct FacetCaptureDraft: Equatable {
    var rawInput = ""
    var descriptionText = ""
    var showDetails = false
    var selectedProjectOverride = ""
    var selectedPriorityOverride = ""
    var overrideDueDate: String?
    var overrideDeadline: String?
    var selectedLabelIds = Set<String>()
    var literalTokens = Set<FacetCaptureToken>()
}

internal struct FacetPendingCapture {
    let draft: FacetCaptureDraft
    let receipt: String?
}

extension FacetCaptureForm {
    /// Strips redundant leading `#` / `@` from project and label chips because the chip
    /// already displays the corresponding `#` (`number`) or `@` (`at`) SF Symbol icon.
    internal static func chipDisplayText(for chip: FacetCaptureChip) -> String {
        switch chip.kind {
        case .project:
            return chip.text.hasPrefix("#") ? String(chip.text.dropFirst()) : chip.text
        case .label:
            return chip.text.hasPrefix("@") ? String(chip.text.dropFirst()) : chip.text
        case .date, .deadline, .recurrence, .priority:
            return chip.text
        }
    }

    internal func applyPendingCaptureText() {
        guard let prefill = windowModel.pendingCaptureText, !prefill.isEmpty else { return }
        draft.rawInput = prefill
        windowModel.pendingCaptureText = nil
    }

    internal func iconName(for kind: FacetCaptureChip.Kind) -> String {
        switch kind {
        case .date: "calendar"
        case .deadline: "calendar.badge.exclamationmark"
        case .recurrence: "repeat"
        case .priority: "flag.fill"
        case .project: "number"
        case .label: "at"
        }
    }
}
