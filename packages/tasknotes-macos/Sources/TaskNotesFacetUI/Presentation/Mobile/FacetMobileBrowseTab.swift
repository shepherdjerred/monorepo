#if os(iOS)
    import Foundation
    import SwiftUI
    import TaskNotesKit

    extension FacetMobileWorkspace {
        internal var mobileBrowseTab: some View {
            NavigationStack(path: $browsePath) {
                List {
                    SwiftUI.Section {
                        NavigationLink(value: FacetDestination.section(.voiceNotes)) {
                            HStack {
                                Label("Voice Notes", systemImage: "waveform")
                                Spacer()
                                if store.voiceNotesBadgeCount > 0 {
                                    Text("\(store.voiceNotesBadgeCount)")
                                        .font(.caption.monospacedDigit())
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                        .accessibilityIdentifier(
                            AccessibilityIdentifier.sidebarSection(.voiceNotes)
                        )
                        Button("Search", systemImage: "magnifyingglass", action: showSearch)
                    }
                    if !store.favoriteProjects.isEmpty || !store.favoriteLabels.isEmpty
                        || !store.favoriteFilters.isEmpty
                    {
                        browseFavoritesSection
                    }
                    browseProjectsSection
                    browseLabelsSection
                    if !store.activeFilters.isEmpty {
                        browseFiltersSection
                    }
                    SwiftUI.Section("Views") {
                        NavigationLink(value: FacetDestination.board) {
                            Label("Priority Board", systemImage: "rectangle.split.3x1")
                        }
                        NavigationLink(value: FacetDestination.section(.completed)) {
                            Label("Completed", systemImage: "checkmark.circle")
                        }
                    }
                }
                .contentMargins(
                    .bottom, FacetNativeStyle.mobileListBottomMargin, for: .scrollContent
                )
                .navigationDestination(for: FacetDestination.self) { target in
                    browseDestinationPage(target)
                }
                .toolbar { browseToolbar }
                .navigationTitle("Browse")
                .navigationBarTitleDisplayMode(.large)
                .refreshable {
                    await store.syncNow()
                }
                .confirmationDialog(
                    pendingDeleteLabel.map { "Delete Label “@\($0.name)”?" } ?? "Delete Label?",
                    isPresented: Binding(
                        get: { pendingDeleteLabel != nil },
                        set: { if !$0 { pendingDeleteLabel = nil } }
                    ),
                    titleVisibility: .visible
                ) {
                    if let targetLabel = pendingDeleteLabel {
                        Button("Delete Label", role: .destructive) {
                            store.deleteLabel(id: targetLabel.id)
                            pendingDeleteLabel = nil
                        }
                    }
                    Button("Cancel", role: .cancel) { pendingDeleteLabel = nil }
                } message: {
                    Text("This removes the label from your workspace.")
                }
                .confirmationDialog(
                    pendingDeleteFilter.map { "Delete Filter “\($0.name)”?" } ?? "Delete Filter?",
                    isPresented: Binding(
                        get: { pendingDeleteFilter != nil },
                        set: { if !$0 { pendingDeleteFilter = nil } }
                    ),
                    titleVisibility: .visible
                ) {
                    if let targetFilter = pendingDeleteFilter {
                        Button("Delete Filter", role: .destructive) {
                            store.deleteFilter(id: targetFilter.id)
                            pendingDeleteFilter = nil
                        }
                    }
                    Button("Cancel", role: .cancel) { pendingDeleteFilter = nil }
                } message: {
                    Text("This permanently deletes the saved filter.")
                }
            }
        }

        private var browseFavoritesSection: some View {
            SwiftUI.Section("Favorites") {
                ForEach(store.favoriteProjects) { project in
                    NavigationLink(value: FacetDestination.project(id: project.id)) {
                        HStack(spacing: 10) {
                            Text("#")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(FacetNativeStyle.swatchColor(project.color))
                                .frame(width: 18, alignment: .center)
                            Text(project.name)
                        }
                    }
                }
                ForEach(store.favoriteLabels) { label in
                    NavigationLink(value: FacetDestination.label(id: label.id)) {
                        Label(label.name, systemImage: "tag")
                    }
                }
                ForEach(store.favoriteFilters) { filter in
                    NavigationLink(value: FacetDestination.filter(id: filter.id)) {
                        Label(
                            filter.name,
                            systemImage: "line.3.horizontal.decrease.circle")
                    }
                }
            }
        }

        private var browseProjectsSection: some View {
            SwiftUI.Section {
                ForEach(store.userProjects) { proj in
                    NavigationLink(value: FacetDestination.project(id: proj.id)) {
                        HStack(spacing: 10) {
                            Text("#")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(FacetNativeStyle.swatchColor(proj.color))
                                .frame(width: 18, alignment: .center)
                            Text(proj.name)
                            Spacer()
                            Text("\(store.openTaskCount(inProject: proj.id))")
                                .foregroundStyle(.secondary)
                        }
                    }
                    .padding(.leading, CGFloat(store.projectPath(proj).count - 1) * 12)
                    .contextMenu {
                        Button("Edit Project…") { onPresentModal(.editProject(proj)) }
                        Button("Archive Project") { store.archive(proj, archived: true) }
                    }
                }
                FacetArchivedProjects(store: store)
            } header: {
                HStack {
                    Text("My Projects")
                    Spacer()
                    Button {
                        onPresentModal(.addProject)
                    } label: {
                        Image(systemName: "plus")
                    }
                    .accessibilityLabel("Add project")
                }
            }
        }

        private var browseLabelsSection: some View {
            SwiftUI.Section {
                ForEach(store.activeLabels) { item in
                    NavigationLink(value: FacetDestination.label(id: item.id)) {
                        Label("@\(item.name)", systemImage: "tag")
                    }
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button("Delete", systemImage: "trash", role: .destructive) {
                            pendingDeleteLabel = item
                        }
                    }
                    .contextMenu {
                        Button("Edit Label…") { onPresentModal(.editLabel(item)) }
                        Button("Delete Label…", role: .destructive) {
                            pendingDeleteLabel = item
                        }
                    }
                }
            } header: {
                HStack {
                    Text("Labels")
                    Spacer()
                    Button {
                        onPresentModal(.addLabel)
                    } label: {
                        Image(systemName: "plus")
                    }
                    .accessibilityLabel("Add label")
                }
            }
        }

        private var browseFiltersSection: some View {
            SwiftUI.Section {
                ForEach(store.activeFilters) { filterItem in
                    NavigationLink(value: FacetDestination.filter(id: filterItem.id)) {
                        Label(
                            filterItem.name,
                            systemImage: "line.3.horizontal.decrease.circle"
                        )
                    }
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button("Delete", systemImage: "trash", role: .destructive) {
                            pendingDeleteFilter = filterItem
                        }
                    }
                    .contextMenu {
                        Button("Edit Filter…") {
                            onPresentModal(.editFilter(filterItem))
                        }
                        Button("Delete Filter…", role: .destructive) {
                            pendingDeleteFilter = filterItem
                        }
                    }
                }
            } header: {
                HStack {
                    Text("Filters")
                    Spacer()
                    Button {
                        onPresentModal(.addFilter)
                    } label: {
                        Image(systemName: "plus")
                    }
                    .accessibilityLabel("Add filter")
                }
            }
        }

        @ToolbarContentBuilder
        private var browseToolbar: some ToolbarContent {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Menu("Add", systemImage: "plus") {
                    Button("New Project…", systemImage: "number") {
                        onPresentModal(.addProject)
                    }
                    Button("New Label…", systemImage: "tag") {
                        onPresentModal(.addLabel)
                    }
                    Button("New Filter…", systemImage: "line.3.horizontal.decrease.circle") {
                        onPresentModal(.addFilter)
                    }
                }
                .accessibilityLabel("Add project, label, or filter")

                Button("Settings", systemImage: "gearshape") { windowModel.showsSettings = true }
            }
        }

        @ViewBuilder
        private func browseDestinationPage(
            _ target: FacetDestination
        ) -> some View {
            if target == .section(.voiceNotes) {
                FacetVoiceNotesView(store: store)
                    .onAppear {
                        windowModel.destination = target
                    }
            } else {
                FacetTaskListView(
                    store: store,
                    windowModel: windowModel,
                    onSelectTask: { task in
                        windowModel.selectTask(task.id, openInspector: true)
                    },
                    onPresentModal: onPresentModal
                )
                .toolbar { searchButton }
                .navigationBarTitleDisplayMode(.inline)
                .onAppear {
                    windowModel.destination = target
                }
            }
        }
    }
#endif
