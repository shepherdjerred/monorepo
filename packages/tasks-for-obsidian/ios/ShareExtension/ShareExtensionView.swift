import Foundation
import Observation
import SwiftUI
import TaskNotesKit
import UIKit

@Observable
@MainActor
internal final class ShareCaptureModel {
    var rawInput: String = ""
    var notes: String = ""
    var saveError: String?

    var parsedPreview: FacetParsedCapture {
        FacetQuickCaptureParser.parse(rawInput, calendar: ViewerCalendar())
    }

    func apply(_ payload: SharedCapturePayload) {
        if rawInput.isEmpty {
            rawInput = payload.title
        }
        if notes.isEmpty {
            notes = payload.notes
        }
    }

    func enqueueCapture() -> Bool {
        let trimmed = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            saveError = "Enter a task title before saving."
            return false
        }
        guard
            let group = FileManager.default.containerURL(
                forSecurityApplicationGroupIdentifier: "group.com.tasksforobsidian"
            )
        else {
            saveError = "Facet cannot access its shared capture queue."
            return false
        }
        do {
            let queue = try FacetIntentQueue(
                directory: group.appendingPathComponent("FacetIntentActions", isDirectory: true)
            )
            _ = try queue.enqueue(title: trimmed, description: notes)
            saveError = nil
            return true
        } catch {
            saveError = error.localizedDescription
            return false
        }
    }
}

internal struct ShareExtensionView: View {
    @Bindable var model: ShareCaptureModel
    let onCancel: () -> Void
    let onComplete: () -> Void

    private var brandColor: Color {
        Color(
            uiColor: UIColor { @Sendable traits in
                let rgb =
                    traits.userInterfaceStyle == .dark
                    ? FacetDesignTokens.dark.brand : FacetDesignTokens.light.brand
                return UIColor(red: rgb.red, green: rgb.green, blue: rgb.blue, alpha: rgb.alpha)
            })
    }

    private var actionFillColor: Color {
        Color(
            uiColor: UIColor { @Sendable traits in
                let rgb =
                    traits.userInterfaceStyle == .dark
                    ? FacetDesignTokens.dark.brandAction : FacetDesignTokens.light.brandAction
                return UIColor(red: rgb.red, green: rgb.green, blue: rgb.blue, alpha: rgb.alpha)
            })
    }

    var body: some View {
        let preview = model.parsedPreview
        NavigationStack {
            Form {
                SwiftUI.Section("Task") {
                    TextField(
                        "Task name (e.g. Read article tomorrow p2)", text: $model.rawInput,
                        axis: .vertical
                    )
                    .lineLimit(1...4)
                    .font(.body)
                    .accessibilityIdentifier("facet.share.title")

                    if !preview.chips.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                ForEach(Array(preview.chips.enumerated()), id: \.offset) {
                                    _, chip in
                                    HStack(spacing: 4) {
                                        Image(systemName: iconName(for: chip.kind))
                                        Text(cleanChipText(chip))
                                    }
                                    .font(.caption.weight(.medium))
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 4)
                                    .background(.quaternary, in: .capsule)
                                }
                            }
                        }
                    }
                }

                SwiftUI.Section("Notes & Link") {
                    TextField("Notes or URL", text: $model.notes, axis: .vertical)
                        .lineLimit(2...6)
                        .font(.subheadline)
                        .accessibilityIdentifier("facet.share.notes")
                }

                if let saveError = model.saveError {
                    SwiftUI.Section {
                        Text(saveError)
                            .font(.caption)
                            .foregroundStyle(.red)
                    }
                }
            }
            .navigationTitle("Add to Facet")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: onCancel)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        if model.enqueueCapture() {
                            onComplete()
                        }
                    }
                    .fontWeight(.semibold)
                    .tint(actionFillColor)
                    .disabled(preview.isEmpty)
                }
            }
        }
        .tint(brandColor)
    }

    private func iconName(for kind: FacetCaptureChip.Kind) -> String {
        switch kind {
        case .date: "calendar"
        case .deadline: "calendar.badge.exclamationmark"
        case .recurrence: "repeat"
        case .priority: "flag.fill"
        case .project: "number"
        case .label: "at"
        }
    }

    private func cleanChipText(_ chip: FacetCaptureChip) -> String {
        switch chip.kind {
        case .project:
            return chip.text.trimmingCharacters(in: CharacterSet(charactersIn: "# "))
        case .label:
            return chip.text.trimmingCharacters(in: CharacterSet(charactersIn: "@ "))
        case .date, .deadline, .recurrence, .priority:
            return chip.text
        }
    }
}
