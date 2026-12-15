import SwiftUI
import TaskNotesKit

internal struct FacetWatchQuickCaptureView: View {
    let watchStore: FacetWatchStore
    let onDismiss: () -> Void

    @State private var rawInput = ""

    private var parsed: FacetParsedCapture {
        let catalog = watchStore.snapshot.captureCatalog()
        return FacetQuickCaptureParser.parse(
            rawInput,
            projects: catalog.projects,
            sections: [],
            labels: catalog.labels,
            defaultProjectId: "",
            calendar: ViewerCalendar()
        )
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    TextField("Task, e.g. Buy milk tomorrow p2", text: $rawInput)
                        .submitLabel(.done)
                        .onSubmit(addTask)

                    if !parsed.chips.isEmpty {
                        previewChips
                    }

                    Button {
                        addTask()
                    } label: {
                        Label("Add Task", systemImage: "plus.circle.fill")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(FacetWatchStyle.actionFill)
                    .disabled(parsed.isEmpty)
                }
                .padding(.horizontal, 4)
            }
            .navigationTitle("Quick Add")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: onDismiss)
                }
            }
        }
    }

    private var previewChips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                ForEach(parsed.chips, id: \.self) { chip in
                    Text(chip.text)
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(chipForeground(for: chip.kind))
                        .padding(.horizontal, 6)
                        .padding(.vertical, 3)
                        .background(
                            chipForeground(for: chip.kind).opacity(0.18),
                            in: .capsule
                        )
                }
            }
        }
    }

    private func chipForeground(for kind: FacetCaptureChip.Kind) -> Color {
        switch kind {
        case .date, .recurrence, .deadline:
            FacetWatchStyle.brand
        case .priority:
            FacetWatchStyle.priorityColor(parsed.priority)
        case .project, .label:
            FacetWatchStyle.brand
        }
    }

    private func addTask() {
        guard !parsed.isEmpty else { return }
        watchStore.submitQuickCapture(rawInput: rawInput)
        onDismiss()
    }
}
