#if os(macOS)
    import Foundation
    import SwiftUI
    import TaskNotesKit

    internal struct FacetNativeWorkspace: View {
        @Bindable var store: FacetStore
        @Bindable var windowModel: FacetWindowModel
        let onPresentModal: (FacetPresentedEntityModal) -> Void
        let onOpenSettings: () -> Void

        @State private var searchFieldPresented = false
        @State private var inspectorDismissals = 0
        @State private var searchState = FacetWorkspaceSearchState()
        @State private var columnVisibility: NavigationSplitViewVisibility = .all
        @State private var showingDisplayPopover = false
        @Environment(\.accessibilityReduceMotion) private var reducedMotion

        var body: some View {
            ZStack {
                NavigationSplitView(columnVisibility: $columnVisibility) {
                    FacetNativeSidebar(
                        store: store,
                        windowModel: windowModel,
                        onPresentModal: onPresentModal,
                        onOpenSettings: onOpenSettings
                    )
                    .navigationSplitViewColumnWidth(
                        min: CGFloat(FacetNativeStyle.tokens.desktop.sidebar.min),
                        ideal: CGFloat(FacetNativeStyle.tokens.desktop.sidebar.ideal),
                        max: CGFloat(FacetNativeStyle.tokens.desktop.sidebar.max)
                    )
                } detail: {
                    ZStack(alignment: .bottom) {
                        detailWorkspaceContent
                            .frame(maxWidth: listWidth)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)

                        if !windowModel.selectedTaskIds.isEmpty {
                            FacetBulkActionBar(store: store, windowModel: windowModel)
                                .padding(.bottom, 18)
                                .transition(
                                    FacetSlideFadeTransition(
                                        edge: .bottom, reducedMotion: reducedMotion)
                                )
                        }
                    }
                    .sheet(
                        isPresented: $searchFieldPresented,
                        onDismiss: { searchState.path = [] },
                        content: {
                            FacetWorkspaceSearch(
                                store: store,
                                windowModel: windowModel,
                                session: searchState
                            ) { destination in
                                searchFieldPresented = false
                                windowModel.destination = destination
                            }
                        }
                    )
                    .sheet(
                        isPresented: $windowModel.showsInspector,
                        onDismiss: { inspectorDismissals += 1 },
                        content: {
                            inspectorColumn
                                .frame(
                                    minWidth: 480, idealWidth: 760,
                                    minHeight: 400, idealHeight: 540
                                )
                        }
                    )
                    .toolbar {
                        if searchState.isShowingCollection(in: store, windowModel: windowModel) {
                            ToolbarItem(placement: .navigation) {
                                Button("Back to Search", systemImage: "chevron.backward") {
                                    showSearch()
                                }
                                .keyboardShortcut(.cancelAction)
                            }
                        }
                        ToolbarItemGroup(placement: .primaryAction) {
                            if case .project(let projectId) = windowModel.destination {
                                Button {
                                    showingDisplayPopover.toggle()
                                } label: {
                                    Label("Display", systemImage: "slider.horizontal.3")
                                }
                                .help("Display options")
                                .popover(isPresented: $showingDisplayPopover) {
                                    FacetDisplayPopoverView(projectId: projectId, store: store)
                                }
                            }

                            Button {
                                _Concurrency.Task { await store.syncNow() }
                            } label: {
                                Label(
                                    "Sync",
                                    systemImage: store.isSyncing
                                        ? "arrow.triangle.2.circlepath.circle.fill"
                                        : "arrow.clockwise"
                                )
                            }
                            .disabled(store.isSyncing || !store.hasConfiguredToken)
                            .help("Sync Now (⌘R)")
                            .accessibilityIdentifier(AccessibilityIdentifier.TaskList.refresh)
                        }
                    }
                }
                .tint(FacetNativeStyle.brand)

                if windowModel.showsCommandPalette {
                    FacetCommandPaletteView(
                        store: store,
                        windowModel: windowModel,
                        onOpenSettings: onOpenSettings,
                        onClose: { windowModel.showsCommandPalette = false }
                    )
                }
            }
            .onChange(of: windowModel.sidebarCollapsed, initial: true) {
                let target: NavigationSplitViewVisibility =
                    windowModel.sidebarCollapsed ? .detailOnly : .all
                if columnVisibility != target {
                    columnVisibility = target
                }
            }
            .onChange(of: columnVisibility) {
                let collapsed = columnVisibility == .detailOnly
                if windowModel.sidebarCollapsed != collapsed {
                    windowModel.sidebarCollapsed = collapsed
                }
            }
            .onChange(of: windowModel.searchFocusedRequest) {
                showSearch()
            }
            .onChange(of: windowModel.destination) { previous, current in
                guard store.resolvedDestination(previous) != current else { return }
                if !searchState.isShowingCollection(in: store, windowModel: windowModel) {
                    searchState.openedCollection = nil
                }
                windowModel.selectedTaskId = nil
                windowModel.clearMultiSelection()
                windowModel.showsInspector = false
            }
            .onChange(of: store.dataRevision) {
                windowModel.reconcileWithStore()
            }
            .background(
                FacetWindowCloseGuard {
                    await store.flushBeforeClose()
                }
                .frame(width: 0, height: 0)
            )
            .focusedSceneValue(\.facetWindowCommands, windowCommandActions)
        }

        private func showSearch() {
            if searchState.isShowingCollection(in: store, windowModel: windowModel),
                let origin = searchState.origin
            {
                windowModel.destination = origin
                searchState.openedCollection = nil
            }
            searchState.applySearchRequest(from: windowModel)
            searchFieldPresented = true
        }
    }

    extension FacetNativeWorkspace {
        @ViewBuilder
        fileprivate var detailWorkspaceContent: some View {
            if windowModel.destination == .section(.voiceNotes) {
                FacetVoiceNotesView(store: store)
            } else {
                FacetTaskListView(
                    store: store,
                    windowModel: windowModel,
                    onSelectTask: { task in
                        windowModel.selectTask(task.id, openInspector: true)
                    },
                    onPresentModal: onPresentModal,
                    onOpenSettings: onOpenSettings,
                    inspectorDismissals: inspectorDismissals
                )
            }
        }

        fileprivate var listWidth: CGFloat {
            switch windowModel.destination {
            case .board, .section(.voiceNotes): .infinity
            case .project(let id) where store.layout(forProject: id) == .board: .infinity
            case .section, .project, .filter, .label: 800
            }
        }

        @ViewBuilder
        fileprivate var inspectorColumn: some View {
            if let selectedId = windowModel.selectedTaskId,
                let task = store.task(for: selectedId)
            {
                FacetTaskInspectorView(
                    task: task,
                    store: store,
                    orderedTaskIds: store.orderedVisibleTaskIDs(for: windowModel),
                    onNavigateTask: { nextId in
                        windowModel.selectedTaskId = nextId
                    },
                    onClose: { windowModel.showsInspector = false }
                )
            } else {
                Button("Close") { windowModel.showsInspector = false }
                    .keyboardShortcut(.cancelAction)
                    .padding()
            }
        }

        fileprivate var windowCommandActions: FacetWindowCommandActions {
            let selectedTask = windowModel.selectedTaskId.flatMap { store.task(for: $0) }
            let hasMulti = !windowModel.selectedTaskIds.isEmpty
            return FacetWindowCommandActions(
                hasSelection: selectedTask != nil || hasMulti,
                inspectorPresented: windowModel.showsInspector,
                newTask: { windowModel.showsCapture = true },
                delete: {
                    if !windowModel.selectedTaskIds.isEmpty {
                        store.bulkDeleteTasks(windowModel.selectedTaskIds)
                        windowModel.clearMultiSelection()
                    } else if let selectedTask {
                        store.deleteTask(selectedTask)
                        windowModel.reconcileWithStore()
                    }
                },
                complete: {
                    if !windowModel.selectedTaskIds.isEmpty {
                        store.bulkCompleteTasks(windowModel.selectedTaskIds)
                        windowModel.clearMultiSelection()
                    } else if let selectedTask {
                        store.toggleTaskCompletion(selectedTask, animateListRemoval: !reducedMotion)
                    }
                },
                find: showSearch,
                toggleInspector: {
                    if selectedTask != nil { windowModel.showsInspector.toggle() }
                },
                toggleCommandPalette: {
                    windowModel.showsCommandPalette.toggle()
                },
                toggleSidebar: {
                    windowModel.sidebarCollapsed.toggle()
                },
                navigate: { target in
                    if target == "inbox" {
                        windowModel.destination = .section(.inbox)
                    } else if target == "today" {
                        windowModel.destination = .section(.today)
                    } else if target == "upcoming" {
                        windowModel.destination = .section(.upcoming)
                    } else if target == "completed" {
                        windowModel.destination = .section(.completed)
                    } else if target == "voice-notes" {
                        windowModel.destination = .section(.voiceNotes)
                    } else if target == "board" {
                        windowModel.destination = .board
                    }
                },
                refresh: {
                    _Concurrency.Task { await store.syncNow() }
                }
            )
        }
    }
#endif
