#if os(iOS)
    import SwiftUI
    import TaskNotesKit

    /// Unified iOS bottom sheet for Layout, Grouping, Sorting, and Show Completed options.
    internal struct FacetMobileDisplaySheet: View {
        let destination: FacetDestination
        let store: FacetStore
        @Environment(\.dismiss) private var dismiss

        private var projectId: String? {
            if case .project(let id) = destination {
                return id
            }
            return nil
        }

        private var supportsCompletedToggle: Bool {
            switch destination {
            case .section(.completed), .board:
                return false
            case .section, .project, .label, .filter:
                return true
            }
        }

        var body: some View {
            NavigationStack {
                Form {
                    if let projectId {
                        SwiftUI.Section("Layout") {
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
                            .accessibilityIdentifier(AccessibilityIdentifier.TaskList.viewMode)
                        }

                        SwiftUI.Section("Organization") {
                            Picker(
                                "Group by",
                                selection: Binding(
                                    get: { store.projectGrouping(projectId) },
                                    set: { store.projectGroups[projectId] = $0.rawValue }
                                )
                            ) {
                                ForEach(FacetProjectGrouping.allCases, id: \.self) { grouping in
                                    Text(grouping.rawValue).tag(grouping)
                                }
                            }

                            Picker(
                                "Sort by",
                                selection: Binding(
                                    get: { store.projectSort(projectId) },
                                    set: { store.projectSorts[projectId] = $0.rawValue }
                                )
                            ) {
                                ForEach(FacetProjectSort.allCases, id: \.self) { sort in
                                    Text(sort.rawValue).tag(sort)
                                }
                            }
                        }
                    }

                    if supportsCompletedToggle {
                        SwiftUI.Section("Tasks") {
                            Toggle(
                                "Show completed tasks",
                                isOn: Binding(
                                    get: { store.showsCompleted(for: destination) },
                                    set: { store.setShowsCompleted($0, for: destination) }
                                )
                            )
                            .accessibilityIdentifier("facet.display.showCompleted")
                        }
                    }
                }
                .navigationTitle("Display")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                }
            }
            .tint(FacetNativeStyle.brand)
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
    }
#endif
