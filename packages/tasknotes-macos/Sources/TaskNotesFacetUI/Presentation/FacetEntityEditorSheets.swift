import Foundation
import SwiftUI
import TaskNotesKit

internal enum FacetPresentedEntityModal: Identifiable, Equatable {
    case organizeTasks(String)
    case addProject
    case editProject(Project)
    case addSection(projectId: String)
    case renameSection(TaskNotesKit.Section)
    case addLabel
    case addFilter
    case editLabel(TaskNotesKit.Label)
    case editFilter(Filter)

    var id: String {
        switch self {
        case .organizeTasks(let id): "organize.\(id)"
        case .addProject: "addProject"
        case .editProject(let project): "editProject.\(project.id)"
        case .addSection(let projectId): "addSection.\(projectId)"
        case .renameSection(let section): "renameSection.\(section.id)"
        case .editLabel(let item): "editLabel.\(item.id)"
        case .editFilter(let item): "editFilter.\(item.id)"
        case .addLabel: "addLabel"
        case .addFilter: "addFilter"
        }
    }
}

internal struct FacetEntityModalSheet: View {
    let modal: FacetPresentedEntityModal
    let store: FacetStore
    let windowModel: FacetWindowModel
    @Environment(\.dismiss) private var dismiss

    init(
        modal: FacetPresentedEntityModal,
        store: FacetStore,
        windowModel: FacetWindowModel? = nil
    ) {
        self.modal = modal
        self.store = store
        self.windowModel = windowModel ?? store.defaultWindowModel
    }

    var body: some View {
        switch modal {
        case .organizeTasks(let id):
            FacetOrganizeTasksSheet(project: id, store: store)
        case .addProject:
            FacetProjectFormSheet(existing: nil, store: store, windowModel: windowModel) {
                dismiss()
            }
        case .editProject(let project):
            FacetProjectFormSheet(existing: project, store: store, windowModel: windowModel) {
                dismiss()
            }
        case .addSection(let projectId):
            FacetSectionFormSheet(projectId: projectId, existing: nil, store: store) { dismiss() }
        case .renameSection(let section):
            FacetSectionFormSheet(
                projectId: section.project_id,
                existing: section,
                store: store
            ) { dismiss() }
        case .editLabel(let item):
            FacetLabelFormSheet(existing: item, store: store, windowModel: windowModel) {
                dismiss()
            }
        case .editFilter(let item):
            FacetFilterFormSheet(existing: item, store: store, windowModel: windowModel) {
                dismiss()
            }
        case .addLabel:
            FacetLabelFormSheet(store: store, windowModel: windowModel) { dismiss() }
        case .addFilter:
            FacetFilterFormSheet(store: store, windowModel: windowModel) { dismiss() }
        }
    }
}

private struct FacetProjectFormSheet: View {
    let existing: Project?
    let store: FacetStore
    let windowModel: FacetWindowModel
    let close: () -> Void

    @State private var name: String
    @State private var color: String
    @State private var parentId: String
    @State private var isFavorite: Bool

    init(
        existing: Project?,
        store: FacetStore,
        windowModel: FacetWindowModel,
        close: @escaping () -> Void
    ) {
        self.existing = existing
        self.store = store
        self.windowModel = windowModel
        self.close = close
        _parentId = State(initialValue: existing?.parent_id ?? "")
        _name = State(initialValue: existing?.name ?? "")
        _color = State(initialValue: existing?.color ?? "blue")
        _isFavorite = State(initialValue: existing?.is_favorite ?? false)
    }

    var body: some View {
        NavigationStack {
            Form {
                TextField("Project name", text: $name)
                Picker("Parent project", selection: $parentId) {
                    Text("My Projects").tag("")
                    ForEach(
                        store.userProjects.filter {
                            !store.projectPath($0).contains(
                                existing.map { store.localStore.resolvedID($0.id) } ?? "")
                        }
                    ) { project in
                        Text(project.name).tag(project.id)
                    }
                }
                FacetColorPickerRow(selectedColor: $color)
                Toggle("Add to Favorites", isOn: $isFavorite)
            }
            .formStyle(.grouped)
            .navigationTitle(existing == nil ? "New Project" : "Edit Project")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: close)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(existing == nil ? "Create" : "Save") {
                        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !trimmed.isEmpty else { return }
                        if let existing {
                            store.updateProject(
                                id: existing.id,
                                name: trimmed,
                                color: color,
                                isFavorite: isFavorite,
                                parentId: parentId.isEmpty
                                    ? .clear : .set(store.localStore.resolvedID(parentId))
                            )
                        } else {
                            let created = store.createProject(
                                name: trimmed,
                                color: color,
                                isFavorite: isFavorite, parentId: parentId.isEmpty ? nil : parentId
                            )
                            windowModel.destination = .project(id: created.id)
                        }
                        close()
                    }
                    .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .frame(minWidth: 360, minHeight: 260)
    }
}

private struct FacetSectionFormSheet: View {
    let projectId: String
    let existing: TaskNotesKit.Section?
    let store: FacetStore
    let close: () -> Void

    @State private var name: String

    init(
        projectId: String,
        existing: TaskNotesKit.Section?,
        store: FacetStore,
        close: @escaping () -> Void
    ) {
        self.projectId = projectId
        self.existing = existing
        self.store = store
        self.close = close
        _name = State(initialValue: existing?.name ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                TextField("Section name", text: $name)
            }
            .formStyle(.grouped)
            .navigationTitle(existing == nil ? "Add Section" : "Rename Section")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: close)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(existing == nil ? "Add" : "Save") {
                        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !trimmed.isEmpty else { return }
                        if let existing {
                            store.renameSection(id: existing.id, name: trimmed)
                        } else {
                            store.createSection(projectId: projectId, name: trimmed)
                        }
                        close()
                    }
                    .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .frame(minWidth: 340, minHeight: 190)
    }
}

private struct FacetLabelFormSheet: View {
    let existing: TaskNotesKit.Label?
    let store: FacetStore
    let windowModel: FacetWindowModel
    let close: () -> Void

    @State private var name = ""
    @State private var color = "teal"
    @State private var isFavorite = false

    init(
        existing: TaskNotesKit.Label? = nil,
        store: FacetStore,
        windowModel: FacetWindowModel,
        close: @escaping () -> Void
    ) {
        self.existing = existing
        self.store = store
        self.windowModel = windowModel
        self.close = close
        _name = State(initialValue: existing?.name ?? "")
        _color = State(initialValue: existing?.color ?? "teal")
        _isFavorite = State(initialValue: existing?.is_favorite ?? false)
    }

    var body: some View {
        NavigationStack {
            Form {
                TextField("Label name (without @)", text: $name)
                FacetColorPickerRow(selectedColor: $color)
                Toggle("Add to Favorites", isOn: $isFavorite)
            }
            .formStyle(.grouped)
            .navigationTitle(existing == nil ? "New Label" : "Edit Label")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: close)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(existing == nil ? "Create" : "Save") {
                        let trimmed =
                            name
                            .trimmingCharacters(in: .whitespacesAndNewlines)
                            .replacingOccurrences(of: "@", with: "")
                        guard !trimmed.isEmpty else { return }
                        if let existing {
                            store.localStore.updateLabel(
                                id: store.localStore.resolvedID(existing.id), name: trimmed,
                                color: color, isFavorite: .set(isFavorite))
                            store.scheduleAutoSync()
                        } else {
                            let created = store.createLabel(
                                name: trimmed,
                                color: color,
                                isFavorite: isFavorite
                            )
                            windowModel.destination = .label(id: created.id)
                        }
                        close()
                    }
                    .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .frame(minWidth: 360, minHeight: 250)
    }
}

private struct FacetFilterFormSheet: View {
    let existing: Filter?
    let store: FacetStore
    let windowModel: FacetWindowModel
    let close: () -> Void

    @State private var name = ""
    @State private var query = "today | overdue"
    @State private var color = "grape"
    @State private var isFavorite = false

    init(
        existing: Filter? = nil,
        store: FacetStore,
        windowModel: FacetWindowModel,
        close: @escaping () -> Void
    ) {
        self.existing = existing
        self.store = store
        self.windowModel = windowModel
        self.close = close
        _name = State(initialValue: existing?.name ?? "")
        _color = State(initialValue: existing?.color ?? "grape")
        _isFavorite = State(initialValue: existing?.is_favorite ?? false)
        _query = State(initialValue: existing?.query ?? "today | overdue")
    }

    var body: some View {
        let previewCount = FacetFilterQueryEvaluator.filterTasks(
            store.localStore.tasks,
            query: query,
            projects: store.activeProjects,
            sections: store.activeSections,
            labels: store.activeLabels,
            calendar: store.calendar
        ).count

        NavigationStack {
            Form {
                TextField("Filter name", text: $name)
                TextField("Query (e.g. p1 & today, #Work | @urgent)", text: $query)
                if let error = FacetFilterQueryEvaluator.validationError(for: query) {
                    Text(error).foregroundStyle(.red)
                } else {
                    Text("\(previewCount) matching tasks").foregroundStyle(.secondary)
                }
                FacetColorPickerRow(selectedColor: $color)
                Toggle("Add to Favorites", isOn: $isFavorite)
            }
            .formStyle(.grouped)
            .navigationTitle(existing == nil ? "New Filter" : "Edit Filter")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: close)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(existing == nil ? "Create" : "Save") {
                        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
                        let trimmedQuery = query.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !trimmedName.isEmpty, !trimmedQuery.isEmpty else { return }
                        if let existing {
                            store.localStore.updateFilter(
                                id: store.localStore.resolvedID(existing.id), name: trimmedName,
                                query: trimmedQuery, color: color, isFavorite: .set(isFavorite))
                            store.scheduleAutoSync()
                        } else {
                            let created = store.createFilter(
                                name: trimmedName,
                                query: trimmedQuery,
                                color: color,
                                isFavorite: isFavorite
                            )
                            windowModel.destination = .filter(id: created.id)
                        }
                        close()
                    }
                    .disabled(
                        name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                            || query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                            || FacetFilterQueryEvaluator.validationError(for: query) != nil
                    )
                }
            }
        }
        .frame(minWidth: 380, minHeight: 300)
    }
}

private struct FacetColorPickerRow: View {
    @Binding var selectedColor: String

    var body: some View {
        Picker("Color", selection: $selectedColor) {
            ForEach(FacetNativeStyle.colorSwatches, id: \.name) { swatch in
                HStack {
                    Circle()
                        .fill(swatch.color)
                        .frame(width: 10, height: 10)
                    Text(swatch.label)
                }
                .tag(swatch.name)
            }
        }
    }
}
