#if os(macOS)
    import Foundation
    import SwiftUI
    import TaskNotesKit

    internal enum FacetSidebarPendingDeletion: Identifiable {
        case project(Project)
        case label(TaskNotesKit.Label)
        case filter(Filter)

        var id: String {
            switch self {
            case .project(let item): "project.\(item.id)"
            case .label(let item): "label.\(item.id)"
            case .filter(let item): "filter.\(item.id)"
            }
        }

        var title: String {
            switch self {
            case .project(let item): "Delete Project “\(item.name)”?"
            case .label(let item): "Delete Label “@\(item.name)”?"
            case .filter(let item): "Delete Filter “\(item.name)”?"
            }
        }

        var message: String {
            switch self {
            case .project:
                "This project and all tasks inside it will be permanently deleted."
            case .label:
                "This label will be removed from all tasks."
            case .filter:
                "This saved filter will be deleted. Tasks will not be affected."
            }
        }

        var actionTitle: String {
            switch self {
            case .project: "Delete Project"
            case .label: "Delete Label"
            case .filter: "Delete Filter"
            }
        }
    }

    internal struct FacetNativeSidebar: View {
        let store: FacetStore
        let windowModel: FacetWindowModel
        let onPresentModal: (FacetPresentedEntityModal) -> Void
        let onOpenSettings: () -> Void

        @State internal var preferPrimaryHighlight = false
        @State internal var pendingDeletion: FacetSidebarPendingDeletion?

        var body: some View {
            List {
                addTaskButton
                searchButton

                SwiftUI.Section {
                    sidebarSectionRow(.inbox, badge: store.inboxCount)
                    sidebarSectionRow(.today, badge: store.todayCount)
                    sidebarSectionRow(.upcoming, badge: 0)
                    sidebarSectionRow(.voiceNotes, badge: store.voiceNotesBadgeCount)
                }

                if !store.favoriteProjects.isEmpty || !store.favoriteFilters.isEmpty
                    || !store.favoriteLabels.isEmpty
                {
                    SwiftUI.Section {
                        ForEach(store.favoriteProjects) { proj in
                            projectRow(proj, inFavorites: true)
                        }
                        ForEach(store.favoriteLabels) { item in
                            labelRow(item, inFavorites: true)
                        }
                        ForEach(store.favoriteFilters) { filterItem in
                            filterRow(filterItem, inFavorites: true)
                        }
                    } header: {
                        plainSectionHeader("Favorites")
                    }
                }

                SwiftUI.Section {
                    ForEach(store.userProjects) { proj in
                        projectRow(proj, inFavorites: false)
                            .padding(.leading, CGFloat(store.projectPath(proj).count - 1) * 12)
                    }
                    FacetArchivedProjects(store: store)
                } header: {
                    sectionHeader("Projects") {
                        onPresentModal(.addProject)
                    }
                }

                SwiftUI.Section {
                    ForEach(store.activeLabels) { item in
                        labelRow(item, inFavorites: false)
                    }
                } header: {
                    sectionHeader("Labels") {
                        onPresentModal(.addLabel)
                    }
                }

                SwiftUI.Section {
                    ForEach(store.activeFilters) { filterItem in
                        filterRow(filterItem, inFavorites: false)
                    }
                } header: {
                    sectionHeader("Filters") {
                        onPresentModal(.addFilter)
                    }
                }

                SwiftUI.Section {
                    sidebarSectionRow(.completed, badge: 0)
                    priorityBoardRow
                } header: {
                    plainSectionHeader("Browse")
                }
            }
            .listStyle(.sidebar)
            .scrollContentBackground(.hidden)
            .background(FacetNativeStyle.sidebarSurface)
            .tint(FacetNativeStyle.brand)
            .onKeyPress(keys: ["q"]) { press in
                guard press.modifiers.isEmpty else { return .ignored }
                windowModel.showsCapture = true
                return .handled
            }
            .safeAreaInset(edge: .bottom) {
                sidebarSyncFooter
            }
            .confirmationDialog(
                pendingDeletion?.title ?? "",
                isPresented: Binding(
                    get: { pendingDeletion != nil },
                    set: { if !$0 { pendingDeletion = nil } }
                ),
                titleVisibility: .visible
            ) {
                if let target = pendingDeletion {
                    Button(target.actionTitle, role: .destructive) {
                        confirmDelete(target)
                    }
                }
                Button("Cancel", role: .cancel) {
                    pendingDeletion = nil
                }
            } message: {
                Text(pendingDeletion?.message ?? "")
            }
            .accessibilityIdentifier(AccessibilityIdentifier.sidebar)
        }

        private func confirmDelete(_ target: FacetSidebarPendingDeletion) {
            switch target {
            case .project(let item):
                store.deleteProject(id: item.id)
            case .label(let item):
                store.deleteLabel(id: item.id)
            case .filter(let item):
                store.deleteFilter(id: item.id)
            }
            windowModel.reconcileWithStore()
            pendingDeletion = nil
        }
    }
#endif
