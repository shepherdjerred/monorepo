#if os(iOS)
    import Foundation
    import SwiftUI
    import TaskNotesKit

    internal enum FacetMobileTab: Hashable {
        case today
        case inbox
        case upcoming
        case browse
    }

    internal struct FacetMobileWorkspace: View {
        @Bindable var store: FacetStore
        @Bindable var windowModel: FacetWindowModel
        var isExternalModalPresented: Bool = false
        let onPresentModal: (FacetPresentedEntityModal) -> Void

        @State private var captureRegions = FacetCaptureDropRegions()
        @GestureState private var dragOffset = CGSize.zero
        @State private var selectedTab: FacetMobileTab = .today
        @State internal var browsePath: [FacetDestination] = []
        @State private var searching = false
        @State internal var pendingDeleteLabel: TaskNotesKit.Label?
        @State internal var pendingDeleteFilter: Filter?
        @State private var searchState = FacetWorkspaceSearchState()
        @State private var searchOriginTab = FacetMobileTab.today
        @State private var searchOriginPath: [FacetDestination] = []
        @Environment(\.accessibilityReduceMotion) private var reducedMotion

        init(
            store: FacetStore,
            windowModel: FacetWindowModel? = nil,
            isExternalModalPresented: Bool = false,
            onPresentModal: @escaping (FacetPresentedEntityModal) -> Void
        ) {
            self.store = store
            self.windowModel = windowModel ?? store.defaultWindowModel
            self.isExternalModalPresented = isExternalModalPresented
            self.onPresentModal = onPresentModal
        }

        private var anySheetPresented: Bool {
            windowModel.showsCapture || windowModel.showsInspector || windowModel.showsSettings
                || windowModel.showsCommandPalette || searching || windowModel.showsDisplaySheet
                || store.bulkScheduleRequest != nil || isExternalModalPresented
        }

        var body: some View {
            ZStack(alignment: .bottomTrailing) {
                TabView(selection: $selectedTab) {
                    mobileTaskStack(for: .section(.inbox))
                        .tabItem {
                            Label("Inbox", systemImage: "tray.fill")
                        }
                        .tag(FacetMobileTab.inbox)

                    mobileTaskStack(for: .section(.today))
                        .tabItem {
                            Label("Today", systemImage: "calendar.badge.clock")
                        }
                        .tag(FacetMobileTab.today)

                    mobileTaskStack(for: .section(.upcoming))
                        .tabItem {
                            Label("Upcoming", systemImage: "calendar")
                        }
                        .tag(FacetMobileTab.upcoming)

                    mobileBrowseTab
                        .tabItem {
                            Label("Browse", systemImage: "square.grid.2x2")
                        }
                        .tag(FacetMobileTab.browse)
                }

                Button {
                    windowModel.captureDestination =
                        selectedTab == .browse && browsePath.isEmpty
                        ? .section(.inbox) : windowModel.destination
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
                        .shadow(color: .black.opacity(0.14), radius: 5, y: 2)
                }
                .offset(dragOffset)
                .highPriorityGesture(captureDrag)
                .padding(.trailing, FacetNativeStyle.mobileCapturePadding)
                .padding(.bottom, 68)
                .opacity(anySheetPresented ? 0 : 1)
                .allowsHitTesting(!anySheetPresented)
                .accessibilityHidden(anySheetPresented)
                .animation(
                    reducedMotion ? nil : .easeOut(duration: 0.16),
                    value: anySheetPresented
                )
                .accessibilityLabel("Quick Add Task")
                .accessibilityIdentifier(AccessibilityIdentifier.TaskList.newTask)

                if windowModel.showsCommandPalette {
                    FacetCommandPaletteView(
                        store: store,
                        windowModel: windowModel,
                        onOpenSettings: { windowModel.showsSettings = true },
                        onClose: { windowModel.showsCommandPalette = false }
                    )
                }
            }
            .environment(\.facetCaptureRegions, captureRegions)
            .tint(FacetNativeStyle.brand)
            .onChange(of: selectedTab) {
                switch selectedTab {
                case .today:
                    windowModel.destination = .section(.today)
                case .inbox:
                    windowModel.destination = .section(.inbox)
                case .upcoming:
                    windowModel.destination = .section(.upcoming)
                case .browse:
                    if let target = browsePath.last { windowModel.destination = target }
                }
            }
            .onChange(of: windowModel.searchFocusedRequest) { showSearch() }
            .onChange(of: windowModel.browseFocusedRequest) {
                browsePath = []
                selectedTab = .browse
            }
            .onChange(of: windowModel.destination) { previous, current in
                guard store.resolvedDestination(previous) != current else { return }
                if !searchState.isShowingCollection(in: store, windowModel: windowModel) {
                    searchState.openedCollection = nil
                }
                switch windowModel.destination {
                case .section(.today):
                    selectedTab = .today
                case .section(.inbox):
                    selectedTab = .inbox
                case .section(.upcoming):
                    selectedTab = .upcoming
                case .section(.completed), .section(.voiceNotes), .board, .project, .label,
                    .filter:
                    if browsePath.last.map(store.resolvedDestination) != windowModel.destination {
                        browsePath = [windowModel.destination]
                    }
                    selectedTab = .browse
                }
            }
            .onChange(of: store.dataRevision) {
                windowModel.reconcileWithStore()
            }
            .sheet(
                isPresented: $searching,
                onDismiss: { searchState.path = [] },
                content: {
                    FacetWorkspaceSearch(
                        store: store,
                        windowModel: windowModel,
                        session: searchState
                    ) { destination in
                        searchOriginTab = selectedTab
                        searchOriginPath = browsePath
                        searching = false
                        windowModel.destination = destination
                        if ![.section(.today), .section(.upcoming), .section(.inbox)].contains(
                            destination)
                        {
                            browsePath = [destination]
                            selectedTab = .browse
                        }
                    }
                }
            )
            .sheet(isPresented: $windowModel.showsDisplaySheet) {
                FacetMobileDisplaySheet(destination: windowModel.destination, store: store)
            }
            .sheet(item: $store.bulkScheduleRequest) { request in
                FacetBulkScheduleSheet(store: store, request: request)
            }
            .sheet(isPresented: $windowModel.showsInspector) {
                if let id = windowModel.selectedTaskId, let latest = store.task(for: id) {
                    NavigationStack {
                        FacetTaskInspectorView(
                            task: latest,
                            store: store,
                            onClose: { windowModel.showsInspector = false }
                        )
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button("Done", systemImage: "xmark") {
                                    windowModel.showsInspector = false
                                }
                            }
                        }
                    }
                }
            }
            .focusedSceneValue(
                \.facetWindowCommands,
                FacetKeyboardCommands.makeWindowActions(
                    store: store,
                    windowModel: windowModel,
                    reducedMotion: reducedMotion,
                    find: showSearch
                )
            )
        }
    }

    extension FacetMobileWorkspace {
        fileprivate var captureDrag: some Gesture {
            DragGesture(minimumDistance: 12, coordinateSpace: .global)
                .updating($dragOffset) { drag, offset, _ in offset = drag.translation }
                .onChanged { drag in
                    let nextTarget = captureRegions.target(at: drag.location)
                    if nextTarget != captureRegions.highlighted {
                        captureRegions.highlighted = nextTarget
                        if nextTarget != nil {
                            store.feedback.triggerSelection()
                        }
                    }
                }
                .onEnded { drag in
                    captureRegions.highlighted = nil
                    guard let target = captureRegions.target(at: drag.location) else { return }
                    windowModel.captureDestination = windowModel.destination
                    windowModel.captureSectionId = nil
                    switch target {
                    case .day(let civil): windowModel.upcomingSelectedDate = civil
                    case .section(let id): windowModel.captureSectionId = id
                    }
                    windowModel.showsCapture = true
                }
        }

        fileprivate func mobileTaskStack(for target: FacetDestination) -> some View {
            NavigationStack {
                FacetTaskListView(
                    store: store,
                    windowModel: windowModel,
                    onSelectTask: { task in
                        windowModel.selectTask(task.id, openInspector: true)
                    },
                    onPresentModal: onPresentModal
                )
                .toolbar { searchButton }
                .refreshable {
                    await store.syncNow()
                }
                .onAppear {
                    windowModel.destination = target
                }
            }
        }

        internal var searchButton: some ToolbarContent {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if windowModel.destination != .section(.completed)
                    && windowModel.destination != .board
                {
                    Button("Display", systemImage: "slider.horizontal.3") {
                        windowModel.showsDisplaySheet = true
                    }
                    .accessibilityLabel("Display")
                    .accessibilityIdentifier(AccessibilityIdentifier.TaskList.viewMode)
                }
                if searchState.isShowingCollection(in: store, windowModel: windowModel) {
                    Button("Back to Search", systemImage: "arrow.uturn.backward") { showSearch() }
                } else {
                    Button("Search", systemImage: "magnifyingglass") { showSearch() }
                }
            }
        }

        internal func showSearch() {
            if searchState.isShowingCollection(in: store, windowModel: windowModel),
                let origin = searchState.origin
            {
                searchState.openedCollection = nil
                browsePath = searchOriginPath
                selectedTab = searchOriginTab
                if selectedTab != .browse || !browsePath.isEmpty {
                    windowModel.destination = origin
                }
            }
            searchState.applySearchRequest(from: windowModel)
            searching = true
        }
    }
#endif
