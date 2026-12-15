import Foundation
import SwiftUI
import TaskNotesKit

internal struct FacetProjectHeaderBar: View {
    let projectId: String
    let store: FacetStore
    let windowModel: FacetWindowModel
    let onPresentModal: (FacetPresentedEntityModal) -> Void

    @State private var showingDisplayPopover = false
    @State private var confirmingDeleteProject = false

    init(
        projectId: String,
        store: FacetStore,
        windowModel: FacetWindowModel? = nil,
        onPresentModal: @escaping (FacetPresentedEntityModal) -> Void
    ) {
        self.projectId = projectId
        self.store = store
        self.windowModel = windowModel ?? store.defaultWindowModel
        self.onPresentModal = onPresentModal
    }

    var body: some View {
        let proj = store.project(for: projectId)
        Group {
            #if os(iOS)
                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        projectTitle(proj)
                        Spacer()
                        if let proj, !proj.is_inbox { projectOverflowMenu(proj) }
                    }
                    HStack {
                        layoutPicker
                        Spacer()
                        addSection
                    }
                }
            #else
                HStack(spacing: 10) {
                    projectTitle(proj)
                    Spacer()
                    displayButton
                    if let proj, !proj.is_inbox { projectOverflowMenu(proj) }
                }
            #endif
        }
        .padding(.horizontal, 20)
        .padding(.top, 16)
        .padding(.bottom, 8)
        .confirmationDialog(
            proj.map { "Delete Project “\($0.name)”?" } ?? "Delete Project?",
            isPresented: $confirmingDeleteProject,
            titleVisibility: .visible
        ) {
            if let proj {
                Button("Delete Project", role: .destructive) {
                    store.deleteProject(id: proj.id)
                    windowModel.reconcileWithStore()
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This project and all tasks inside it will be permanently deleted.")
        }
    }

    @ViewBuilder
    private func projectTitle(_ project: Project?) -> some View {
        if let project {
            Text("#")
                .font(.title2.weight(.bold))
                .foregroundStyle(FacetNativeStyle.swatchColor(project.color))
            Text(project.name)
                .font(.title2.bold())
                .foregroundStyle(FacetNativeStyle.text)
                .focusable()
                .modifier(FacetTaskFocus(target: .heading))
                .accessibilityIdentifier(AccessibilityIdentifier.TaskList.heading)
        }
    }

    #if os(macOS)
        private var displayButton: some View {
            Button {
                showingDisplayPopover.toggle()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "slider.horizontal.3")
                    Text("Display")
                }
                .font(.subheadline)
                .foregroundStyle(FacetNativeStyle.textSecondary)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .popover(isPresented: $showingDisplayPopover) {
                FacetDisplayPopoverView(projectId: projectId, store: store)
            }
            .accessibilityIdentifier(AccessibilityIdentifier.TaskList.viewMode)
        }
    #endif

    private var layoutPicker: some View {
        Picker(
            "Layout",
            selection: Binding(
                get: { store.layout(forProject: projectId) },
                set: { store.setLayout($0, forProject: projectId) }
            )
        ) {
            ForEach(FacetProjectLayout.allCases, id: \.self) { mode in
                Label(mode.title, systemImage: mode.systemImage).tag(mode)
            }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .frame(maxWidth: 150)
        .accessibilityIdentifier(AccessibilityIdentifier.TaskList.viewMode)
    }

    private var addSection: some View {
        Button {
            onPresentModal(.addSection(projectId: projectId))
        } label: {
            Label("Add Section", systemImage: "plus")
        }
        .controlSize(.small)
    }

    private func projectOverflowMenu(_ proj: Project) -> some View {
        Menu {
            Button("Add Section…") { onPresentModal(.addSection(projectId: proj.id)) }
            Button("Organize Tasks…") { onPresentModal(.organizeTasks(proj.id)) }
            #if os(iOS)
                Picker(
                    "Sort by",
                    selection: Binding(
                        get: { store.projectSort(proj.id) },
                        set: { store.projectSorts[proj.id] = $0.rawValue })
                ) {
                    ForEach(FacetProjectSort.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                Picker(
                    "Group by",
                    selection: Binding(
                        get: { store.projectGrouping(proj.id) },
                        set: { store.projectGroups[proj.id] = $0.rawValue })
                ) {
                    ForEach(FacetProjectGrouping.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
            #endif
            Button("Edit Project…") {
                onPresentModal(.editProject(proj))
            }
            Button(proj.is_favorite ? "Remove from Favorites" : "Add to Favorites") {
                store.toggleProjectFavorite(proj)
            }
            Divider()
            Button("Archive Project") { store.archive(proj, archived: true) }
            Button("Delete Project…", role: .destructive) {
                confirmingDeleteProject = true
            }
        } label: {
            Image(systemName: "ellipsis")
                .foregroundStyle(FacetNativeStyle.textSecondary)
                .frame(width: 24, height: 24)
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .frame(width: 26)
    }
}

#if os(macOS)
    internal struct FacetDisplayPopoverView: View {
        let projectId: String?
        let store: FacetStore

        var body: some View {
            VStack(alignment: .leading, spacing: 14) {
                Text("Display")
                    .font(.headline)

                if let projectId {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Layout")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(FacetNativeStyle.textSecondary)
                        Picker(
                            "Layout",
                            selection: Binding(
                                get: { store.layout(forProject: projectId) },
                                set: { store.setLayout($0, forProject: projectId) }
                            )
                        ) {
                            ForEach(FacetProjectLayout.allCases, id: \.self) { mode in
                                Label(mode.title, systemImage: mode.systemImage).tag(mode)
                            }
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                    }

                    Divider()

                    HStack {
                        Text("Group by")
                            .font(.subheadline)
                            .foregroundStyle(FacetNativeStyle.textSecondary)
                        Spacer()
                        Picker(
                            "Group by",
                            selection: Binding(
                                get: { store.projectGrouping(projectId) },
                                set: { store.projectGroups[projectId] = $0.rawValue }
                            )
                        ) {
                            ForEach(FacetProjectGrouping.allCases, id: \.self) {
                                Text($0.rawValue).tag($0)
                            }
                        }
                        .labelsHidden()
                        .frame(width: 130)
                    }

                    HStack {
                        Text("Sort by")
                            .font(.subheadline)
                            .foregroundStyle(FacetNativeStyle.textSecondary)
                        Spacer()
                        Picker(
                            "Sort by",
                            selection: Binding(
                                get: { store.projectSort(projectId) },
                                set: { store.projectSorts[projectId] = $0.rawValue }
                            )
                        ) {
                            ForEach(FacetProjectSort.allCases, id: \.self) {
                                Text($0.rawValue).tag($0)
                            }
                        }
                        .labelsHidden()
                        .frame(width: 130)
                    }
                } else {
                    Text("List layout · Ordered by priority & schedule")
                        .font(.caption)
                        .foregroundStyle(FacetNativeStyle.textSecondary)
                }
            }
            .padding(14)
            .frame(width: 260)
            .tint(FacetNativeStyle.brand)
        }
    }
#endif
