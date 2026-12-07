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

        private var anySheetPresented: Bool {
            store.showsCapture || store.showsInspector || store.showsSettings || searching
                || store.showsDisplaySheet || store.bulkScheduleRequest != nil
                || isExternalModalPresented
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
                    store.captureDestination =
                        selectedTab == .browse && browsePath.isEmpty
                        ? .section(.inbox) : store.destination
                    store.captureSectionId = nil
                    store.showsCapture = true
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
            }
            .environment(\.facetCaptureRegions, captureRegions)
            .tint(FacetNativeStyle.brand)
            .onChange(of: selectedTab) {
                switch selectedTab {
                case .today:
                    store.destination = .section(.today)
                case .inbox:
                    store.destination = .section(.inbox)
                case .upcoming:
                    store.destination = .section(.upcoming)
                case .browse:
                    if let target = browsePath.last { store.destination = target }
                }
            }
            .onChange(of: store.searchFocusedRequest) { showSearch() }
            .onChange(of: store.browseFocusedRequest) {
                browsePath = []
                selectedTab = .browse
            }
            .onChange(of: store.destination) { previous, current in
                guard store.resolvedDestination(previous) != current else { return }
                if !searchState.isShowingCollection(in: store) {
                    searchState.openedCollection = nil
                }
                switch store.destination {
                case .section(.today):
                    selectedTab = .today
                case .section(.inbox):
                    selectedTab = .inbox
                case .section(.upcoming):
                    selectedTab = .upcoming
                case .section(.completed), .section(.voiceNotes), .board, .project, .label,
                    .filter:
                    if browsePath.last.map(store.resolvedDestination) != store.destination {
                        browsePath = [store.destination]
                    }
                    selectedTab = .browse
                }
            }
            .sheet(
                isPresented: $searching,
                onDismiss: { searchState.path = [] },
                content: {
                    FacetWorkspaceSearch(store: store, session: searchState) { destination in
                        searchOriginTab = selectedTab
                        searchOriginPath = browsePath
                        searching = false
                        store.destination = destination
                        if ![.section(.today), .section(.upcoming), .section(.inbox)].contains(
                            destination)
                        {
                            browsePath = [destination]
                            selectedTab = .browse
                        }
                    }
                }
            )
            .sheet(isPresented: $store.showsDisplaySheet) {
                FacetMobileDisplaySheet(destination: store.destination, store: store)
            }
            .sheet(item: $store.bulkScheduleRequest) { request in
                FacetBulkScheduleSheet(store: store, request: request)
            }
            .sheet(isPresented: $store.showsInspector) {
                if let id = store.selectedTaskId, let latest = store.task(for: id) {
                    NavigationStack {
                        FacetTaskInspectorView(
                            task: latest,
                            store: store,
                            onClose: { store.showsInspector = false }
                        )
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button("Done", systemImage: "xmark") {
                                    store.showsInspector = false
                                }
                            }
                        }
                    }
                }
            }
        }

        private var captureDrag: some Gesture {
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
                    store.captureDestination = store.destination
                    store.captureSectionId = nil
                    switch target {
                    case .day(let civil): store.upcomingSelectedDate = civil
                    case .section(let id): store.captureSectionId = id
                    }
                    store.showsCapture = true
                }
        }

        private func mobileTaskStack(for target: FacetDestination) -> some View {
            NavigationStack {
                FacetTaskListView(
                    store: store,
                    onSelectTask: { task in
                        store.selectedTaskId = task.id
                        store.showsInspector = true
                    },
                    onPresentModal: onPresentModal
                )
                .toolbar { searchButton }
                .refreshable {
                    await store.syncNow()
                }
                .onAppear {
                    store.destination = target
                }
            }
        }

        internal var searchButton: some ToolbarContent {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if store.destination != .section(.completed) && store.destination != .board {
                    Button("Display", systemImage: "slider.horizontal.3") {
                        store.showsDisplaySheet = true
                    }
                    .accessibilityLabel("Display")
                    .accessibilityIdentifier(AccessibilityIdentifier.TaskList.viewMode)
                }
                if searchState.isShowingCollection(in: store) {
                    Button("Back to Search", systemImage: "arrow.uturn.backward") { showSearch() }
                } else {
                    Button("Search", systemImage: "magnifyingglass") { showSearch() }
                }
            }
        }

        internal func showSearch() {
            if searchState.isShowingCollection(in: store), let origin = searchState.origin {
                searchState.openedCollection = nil
                browsePath = searchOriginPath
                selectedTab = searchOriginTab
                if selectedTab != .browse || !browsePath.isEmpty { store.destination = origin }
            }
            searchState.applySearchRequest(from: store)
            searching = true
        }
    }
#endif
