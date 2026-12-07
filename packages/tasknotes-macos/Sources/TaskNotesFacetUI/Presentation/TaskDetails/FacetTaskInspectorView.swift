import Foundation
import SwiftUI
import TaskNotesKit

internal struct FacetTaskInspectorView: View {
    @Environment(\.dynamicTypeSize) var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) var reducedMotion
    let task: Task
    let store: FacetStore
    let orderedTaskIds: [String]
    var onNavigateTask: ((String) -> Void)?
    var onClose: (() -> Void)?

    @State private var titleDraft: String
    @State private var descriptionDraft: String
    @State private var editingMarkdownSource = false
    @State private var expandedSubtasks = false
    @FocusState private var titleFocused: Bool
    @FocusState private var editingDescription: Bool
    @State var showingRecurrenceSheet = false
    @State var showingLabels = false
    @State var showingSchedule = false
    #if os(iOS)
        private static var previewHeight: PresentationDetent {
            let fraction = FacetNativeStyle.tokens.mobile.detailDetents.first ?? 0.75
            return fraction >= 1.0 ? .large : .fraction(fraction)
        }

        private static var sheetDetents: Set<PresentationDetent> {
            Set(
                FacetNativeStyle.tokens.mobile.detailDetents.map { fraction in
                    fraction >= 1.0
                        ? PresentationDetent.large : PresentationDetent.fraction(fraction)
                }
            )
        }

        @State private var detailHeight = Self.previewHeight
    #endif

    init(
        task: Task,
        store: FacetStore,
        orderedTaskIds: [String] = [],
        onNavigateTask: ((String) -> Void)? = nil,
        onClose: (() -> Void)? = nil
    ) {
        self.task = task
        self.store = store
        self.orderedTaskIds = orderedTaskIds
        self.onNavigateTask = onNavigateTask
        self.onClose = onClose
        _titleDraft = State(initialValue: task.title)
        _descriptionDraft = State(initialValue: task.description)
        _expandedSubtasks = State(initialValue: !store.subtasks(of: task.id).isEmpty)
    }

    var body: some View {
        Group {
            #if os(macOS)
                desktopBody
            #else
                mobileBody
            #endif
        }
        .tint(FacetNativeStyle.brand)
        .onDisappear {
            guard store.task(for: task.id) != nil else { return }
            commitTitleIfChanged()
            if editingMarkdownSource { commitDescriptionIfChanged() }
        }
        .onChange(of: task.id) { oldID, newID in
            guard store.localStore.resolvedID(oldID) != newID else { return }
            titleDraft = task.title
            descriptionDraft = task.description
            editingMarkdownSource = false
            expandedSubtasks = !store.subtasks(of: task.id).isEmpty
        }
        .onChange(of: task.title) {
            if !titleFocused && titleDraft != task.title {
                titleDraft = task.title
            }
        }
        .onChange(of: task.description) {
            if !editingMarkdownSource && descriptionDraft != task.description {
                descriptionDraft = task.description
            }
        }
        .sheet(isPresented: $showingRecurrenceSheet) {
            FacetRecurrenceEditorSheet(
                currentRule: task.recurrence_rule,
                calendar: store.calendar,
                basis: task.recurrence_basis ?? .scheduled,
                onApply: { rule, basis in
                    store.patchTask(
                        id: task.id,
                        patch: FacetTaskPatch(recurrenceBasis: basis, recurrenceRule: .set(rule))
                    )
                },
                onClear: {
                    store.patchTask(
                        id: task.id,
                        patch: FacetTaskPatch(recurrenceRule: .clear)
                    )
                }
            )
        }
        .sheet(isPresented: $showingLabels) {
            FacetInspectorLabelsSection(task: task, store: store)
                .presentationDetents([.medium, .large])
        }
        .accessibilityIdentifier(AccessibilityIdentifier.Inspector.panel)
    }

    #if os(iOS)
        private var mobileBody: some View {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    VStack(alignment: .leading, spacing: 10) {
                        headerSection
                        descriptionSection
                        projectPickerRow
                        sectionPickerRow
                        dueDateRow
                        if dynamicTypeSize.isAccessibilitySize {
                            VStack(alignment: .leading, spacing: 8) {
                                priorityPickerRow
                                labelsButton
                                recurrenceRow
                                deadlineControl
                            }
                            .buttonStyle(.bordered)
                            .buttonBorderShape(.capsule)
                        } else {
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 8) {
                                    priorityChip
                                        .fixedSize(horizontal: true, vertical: false)
                                    labelsButton
                                        .fixedSize(horizontal: true, vertical: false)
                                    recurrenceRow
                                        .fixedSize(horizontal: true, vertical: false)
                                    deadlineControl
                                        .fixedSize(horizontal: true, vertical: false)
                                }
                                .buttonStyle(.bordered)
                                .buttonBorderShape(.capsule)
                                .font(.subheadline)
                                .padding(.vertical, 2)
                                .padding(.horizontal, 1)
                            }
                        }
                    }
                    .padding(14)
                    .background(.background, in: .rect(cornerRadius: 14))
                    subtasksSection
                    FacetTaskCommentsView(task: task, store: store)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
            }
            .background(Color(.systemGroupedBackground))
            .presentationDetents(
                dynamicTypeSize.isAccessibilitySize ? [.large] : Self.sheetDetents,
                selection: $detailHeight
            )
            .presentationDragIndicator(.visible)
            .onChange(of: titleFocused || editingMarkdownSource || expandedSubtasks) {
                if titleFocused || editingMarkdownSource || expandedSubtasks {
                    detailHeight = .large
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                FacetCommentComposer(task: task, store: store)
            }
        }
    #endif

    internal var mainContent: some View {
        VStack(alignment: .leading, spacing: 16) {
            headerSection
            descriptionSection
            subtasksSection
            FacetTaskCommentsView(task: task, store: store)
        }
    }

    private var subtasksSection: some View {
        DisclosureGroup(isExpanded: $expandedSubtasks) {
            FacetInspectorSubtasksSection(task: task, store: store)
        } label: {
            let children = store.subtasks(of: task.id)
            Label(
                children.isEmpty ? "Add subtasks" : "Subtasks (\(children.count))",
                systemImage: "checklist")
        }
        .font(.subheadline)
    }
}

extension FacetTaskInspectorView {
    fileprivate var headerSection: some View {
        let isChecked =
            store.completionRow(for: task.id).map { !$0.previous.completed } ?? task.completed
        return HStack(alignment: .top, spacing: 10) {
            Button {
                store.toggleTaskCompletion(task, animateListRemoval: !reducedMotion)
            } label: {
                FacetPriorityCheckboxView(priority: task.priority, isChecked: isChecked, size: 22)
            }
            .buttonStyle(.plain)
            .padding(.top, 3)
            #if os(iOS)
                .frame(minWidth: 44, minHeight: 44)
            #endif
            .accessibilityLabel(isChecked ? "Reopen task" : "Complete task")
            .accessibilityValue(
                task.priority != .p4 ? FacetNativeStyle.priorityFullTitle(task.priority) : ""
            )

            TextField("Task title", text: $titleDraft, axis: .vertical)
                .font(.title2.bold())
                .focused($titleFocused)
                .onChange(of: titleFocused) { if !titleFocused { commitTitleIfChanged() } }
                .textFieldStyle(.plain)
                .onSubmit { commitTitleIfChanged() }
                .accessibilityIdentifier(AccessibilityIdentifier.Inspector.title)

            if titleDraft.trimmingCharacters(in: .whitespacesAndNewlines) != task.title {
                Button("Save") { commitTitleIfChanged() }
                    .controlSize(.small)
                    .buttonStyle(.borderedProminent)
                    .tint(FacetNativeStyle.actionFill)
            }

            #if os(iOS)
                Menu("More actions", systemImage: "ellipsis") {
                    Button("Delete Task", systemImage: "trash", role: .destructive) {
                        store.deleteTask(task)
                        onClose?()
                    }
                    .accessibilityIdentifier(AccessibilityIdentifier.Inspector.deleteTask)
                }
                .labelStyle(.iconOnly)
                .fixedSize()
            #endif
        }
    }

    fileprivate var descriptionSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            if editingMarkdownSource || !task.description.isEmpty {
                HStack {
                    Text("Description")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button(editingMarkdownSource ? "Done" : "Edit") {
                        if editingMarkdownSource {
                            commitDescriptionIfChanged()
                        }
                        editingMarkdownSource.toggle()
                        editingDescription = editingMarkdownSource
                    }
                    .controlSize(.small)
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier(AccessibilityIdentifier.Inspector.detailsMode)
                }
            }

            if editingMarkdownSource {
                TextEditor(text: $descriptionDraft)
                    .focused($editingDescription)
                    .onAppear { editingDescription = true }
                    .font(.system(.body, design: .monospaced))
                    .frame(minHeight: 110)
                    .padding(6)
                    .background(.quinary, in: .rect(cornerRadius: 8))
                    .accessibilityIdentifier(AccessibilityIdentifier.Inspector.detailsSource)
            } else if task.description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Button("Add description", systemImage: "text.alignleft") {
                    editingMarkdownSource = true
                }
                .buttonStyle(.borderless)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier(AccessibilityIdentifier.Inspector.detailsMode)
            } else {
                renderedMarkdownView
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.quinary, in: .rect(cornerRadius: 8))
                    .accessibilityIdentifier(AccessibilityIdentifier.Inspector.details)
            }
        }
    }

    @ViewBuilder
    private var renderedMarkdownView: some View {
        switch Result(catching: { try MarkdownBody.of(source: task.description) }) {
        case .success(let markdown):
            FacetMarkdownBodyView(markdown)
        case .failure:
            Text(task.description)
                .font(.body)
        }
    }

    private func commitTitleIfChanged() {
        let trimmed = titleDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != task.title else { return }
        store.patchTask(id: task.id, patch: FacetTaskPatch(title: trimmed))
    }

    private func commitDescriptionIfChanged() {
        guard descriptionDraft != task.description else { return }
        store.patchTask(id: task.id, patch: FacetTaskPatch(description: descriptionDraft))
    }
}
