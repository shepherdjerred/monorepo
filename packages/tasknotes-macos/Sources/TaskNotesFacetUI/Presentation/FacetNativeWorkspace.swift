import Foundation
import SwiftUI
import TaskNotesKit

internal struct FacetNativeWorkspace: View {
    @Bindable var store: FacetStore
    @Bindable var windowModel: FacetWindowModel
    var isExternalModalPresented: Bool = false
    let onPresentModal: (FacetPresentedEntityModal) -> Void
    let onOpenSettings: () -> Void

    @State private var searchFieldPresented = false
    @State private var inspectorDismissals = 0
    @State private var searchState = FacetWorkspaceSearchState()
    @State private var columnVisibility: NavigationSplitViewVisibility = .all
    #if os(macOS)
        @State private var showingDisplayPopover = false
    #endif
    @Environment(\.accessibilityReduceMotion) private var reducedMotion

    private var anySheetPresented: Bool {
        #if os(iOS)
            let bulkActive = store.bulkScheduleRequest != nil
        #else
            let bulkActive = false
        #endif
        return windowModel.showsCapture || windowModel.showsInspector || windowModel.showsSettings
            || windowModel.showsCommandPalette || searchFieldPresented
            || windowModel.showsDisplaySheet || bulkActive || isExternalModalPresented
    }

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
                #if os(iOS)
                    .navigationTitle("Facet")
                    .navigationBarTitleDisplayMode(.inline)
                #endif
            } detail: {
                ZStack(alignment: .bottom) {
                    detailWorkspaceContent
                        .frame(maxWidth: listWidth)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                        .background(FacetNativeStyle.canvasSurface)

                    if !windowModel.selectedTaskIds.isEmpty {
                        FacetBulkActionBar(store: store, windowModel: windowModel)
                            .padding(.bottom, 18)
                            .transition(
                                FacetSlideFadeTransition(
                                    edge: .bottom, reducedMotion: reducedMotion)
                            )
                    }
                }
                #if os(iOS)
                    .overlay(alignment: .bottomTrailing) {
                        if windowModel.destination != .section(.voiceNotes) {
                            iPadQuickAddButton
                        }
                    }
                #endif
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
                #if os(iOS)
                    .sheet(isPresented: $windowModel.showsDisplaySheet) {
                        FacetMobileDisplaySheet(destination: windowModel.destination, store: store)
                    }
                    .sheet(item: $store.bulkScheduleRequest) { request in
                        FacetBulkScheduleSheet(store: store, request: request)
                    }
                #endif
                .sheet(
                    isPresented: $windowModel.showsInspector,
                    onDismiss: { inspectorDismissals += 1 },
                    content: {
                        #if os(macOS)
                            inspectorColumn
                                .frame(
                                    minWidth: 480, idealWidth: 760,
                                    minHeight: 400, idealHeight: 540
                                )
                        #else
                            NavigationStack {
                                inspectorColumn
                                    .navigationBarTitleDisplayMode(.inline)
                                    .toolbar {
                                        ToolbarItem(placement: .cancellationAction) {
                                            Button("Done", systemImage: "xmark") {
                                                windowModel.showsInspector = false
                                            }
                                        }
                                    }
                            }
                        #endif
                    }
                )
                .toolbar { workspaceToolbar }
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
        #if os(macOS)
            .background(
                FacetWindowCloseGuard {
                    await store.flushBeforeClose()
                }
                .frame(width: 0, height: 0)
            )
        #endif
        .focusedSceneValue(\.facetWindowCommands, windowCommandActions)
    }
}

extension FacetNativeWorkspace {
    #if os(iOS)
        fileprivate var iPadQuickAddButton: some View {
            Button {
                windowModel.captureDestination = windowModel.destination
                windowModel.captureSectionId = nil
                windowModel.showsCapture = true
            } label: {
                Image(systemName: "plus")
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(.white)
                    .frame(
                        width: FacetNativeStyle.mobileCaptureDiameter,
                        height: FacetNativeStyle.mobileCaptureDiameter
                    )
                    .background(FacetNativeStyle.actionFill, in: .circle)
                    .shadow(color: .black.opacity(0.16), radius: 6, y: 2)
            }
            .padding(.trailing, FacetNativeStyle.mobileCapturePadding)
            .padding(.bottom, 24)
            .opacity(anySheetPresented ? 0 : 1)
            .allowsHitTesting(!anySheetPresented)
            .accessibilityHidden(anySheetPresented)
            .animation(
                reducedMotion ? nil : .easeOut(duration: 0.16),
                value: anySheetPresented
            )
            .accessibilityLabel("Quick Add Task")
            .accessibilityIdentifier(AccessibilityIdentifier.TaskList.newTask)
        }
    #endif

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

    @ToolbarContentBuilder
    fileprivate var workspaceToolbar: some ToolbarContent {
        if searchState.isShowingCollection(in: store, windowModel: windowModel) {
            #if os(macOS)
                ToolbarItem(placement: .navigation) {
                    Button("Back to Search", systemImage: "chevron.backward") {
                        showSearch()
                    }
                    .keyboardShortcut(.cancelAction)
                }
            #else
                ToolbarItem(placement: .topBarLeading) {
                    Button("Back to Search", systemImage: "chevron.backward") {
                        showSearch()
                    }
                }
            #endif
        }

        #if os(macOS)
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
                syncToolbarButton
            }
        #else
            ToolbarItemGroup(placement: .topBarTrailing) {
                if windowModel.destination != .section(.completed)
                    && windowModel.destination != .section(.voiceNotes)
                    && windowModel.destination != .board
                {
                    Button("Display", systemImage: "slider.horizontal.3") {
                        windowModel.showsDisplaySheet = true
                    }
                    .accessibilityLabel("Display")
                    .accessibilityIdentifier(AccessibilityIdentifier.TaskList.viewMode)
                }
                Button("Search", systemImage: "magnifyingglass") {
                    showSearch()
                }
                .accessibilityLabel("Search")
                syncToolbarButton
            }
        #endif
    }

    private var syncToolbarButton: some View {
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

    fileprivate func showSearch() {
        if searchState.isShowingCollection(in: store, windowModel: windowModel),
            let origin = searchState.origin
        {
            windowModel.destination = origin
            searchState.openedCollection = nil
        }
        searchState.applySearchRequest(from: windowModel)
        searchFieldPresented = true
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
        FacetKeyboardCommands.makeWindowActions(
            store: store,
            windowModel: windowModel,
            reducedMotion: reducedMotion,
            find: showSearch
        )
    }
}
