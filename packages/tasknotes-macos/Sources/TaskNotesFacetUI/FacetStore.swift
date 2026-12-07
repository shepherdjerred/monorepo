public import Foundation
import Network
import OSLog
public import Observation
public import SwiftUI
public import TaskNotesKit

/// Per-window keyboard and menu command hooks exposed via `FocusedValues`.
public struct FacetWindowCommandActions {
    public let hasSelection: Bool
    public let inspectorPresented: Bool
    public let newTask: @MainActor () -> Void
    public let delete: @MainActor () -> Void
    public let complete: @MainActor () -> Void
    public let find: @MainActor () -> Void
    public let toggleInspector: @MainActor () -> Void
    public let navigate: @MainActor (String) -> Void
    public let refresh: @MainActor () -> Void

    public init(
        hasSelection: Bool,
        inspectorPresented: Bool,
        newTask: @escaping @MainActor () -> Void,
        delete: @escaping @MainActor () -> Void,
        complete: @escaping @MainActor () -> Void,
        find: @escaping @MainActor () -> Void,
        toggleInspector: @escaping @MainActor () -> Void,
        navigate: @escaping @MainActor (String) -> Void,
        refresh: @escaping @MainActor () -> Void
    ) {
        self.hasSelection = hasSelection
        self.inspectorPresented = inspectorPresented
        self.newTask = newTask
        self.delete = delete
        self.complete = complete
        self.find = find
        self.toggleInspector = toggleInspector
        self.navigate = navigate
        self.refresh = refresh
    }
}

private struct FacetWindowCommandsKey: FocusedValueKey {
    typealias Value = FacetWindowCommandActions
}

extension FocusedValues {
    public var facetWindowCommands: FacetWindowCommandActions? {
        get { self[FacetWindowCommandsKey.self] }
        set { self[FacetWindowCommandsKey.self] = newValue }
    }
}

/// Project presentation mode (Todoist List vs Board).
public enum FacetProjectLayout: String, CaseIterable, Codable, Sendable, Equatable {
    case list
    case board

    public var title: String {
        switch self {
        case .list: "List"
        case .board: "Board"
        }
    }

    public var systemImage: String {
        switch self {
        case .list: "list.bullet"
        case .board: "rectangle.split.3x1"
        }
    }
}

private struct DatabaseOpenOutcome {
    let database: FacetSQLiteDatabase?
    let failureMessage: String?
    let folderName: String
}

/// Shared `@MainActor` Observable store coordinating SQLite persistence, `/api/v1/sync`,
/// Keychain credentials, notifications, sensory feedback, and Todoist workspace state.
@Observable
@MainActor
public final class FacetStore {
    internal static let logger = Logger(subsystem: "red.sjer.facet", category: "Store")

    public let localStore: FacetLocalStore
    public let feedback: FacetFeedbackController
    public let isIsolatedLaunch: Bool

    private var navigationTarget: FacetDestination = .section(.today)
    public var destination: FacetDestination {
        get { resolvedDestination(navigationTarget) }
        set { navigationTarget = newValue }
    }
    private var inspectorTaskId: String?
    public var selectedTaskId: String? {
        get { inspectorTaskId.map(localStore.resolvedID) }
        set { inspectorTaskId = newValue }
    }
    public var searchQuery: String = ""
    public var searchFocusedRequest: Int = 0
    public var browseFocusedRequest: Int = 0
    public var pendingCaptureText: String?
    public var pendingSearchQuery: String?
    public var showsInspector: Bool = false
    #if os(iOS)
        internal var bulkScheduleRequest: FacetBulkScheduleRequest?
    #endif
    public var showsCapture: Bool = false
    public var showsSettings: Bool = false
    public var upcomingSelectedDate: String?
    internal var captureDestination: FacetDestination?
    internal var captureSectionId: String?
    public var upcomingSelectedDayOffset: Int {
        get {
            guard let upcomingSelectedDate,
                let date = ViewerCalendar.date(
                    fromCivil: upcomingSelectedDate, timeZone: calendar.timeZone)
            else { return 0 }
            return calendar.gregorianCalendar.dateComponents(
                [.day], from: calendar.gregorianCalendar.startOfDay(for: calendar.instant), to: date
            ).day ?? 0
        }
        set { upcomingSelectedDate = calendar.addingDays(newValue) }
    }
    public var projectLayouts: [String: FacetProjectLayout] = [:] {
        didSet {
            defaults.set(projectLayouts.mapValues(\.rawValue), forKey: "Facet.projectLayouts")
        }
    }
    internal var projectSorts: [String: String] {
        didSet { defaults.set(projectSorts, forKey: "Facet.projectSorts") }
    }
    internal var projectGroups: [String: String] {
        didSet { defaults.set(projectGroups, forKey: "Facet.projectGroups") }
    }

    public internal(set) var serverURLString: String
    public internal(set) var hasConfiguredToken: Bool = false
    public internal(set) var errorBanner: String?
    public internal(set) var undoToastMessage: String?
    public internal(set) var pendingVoiceNoteUploads: [FacetPendingVoiceNoteUpload] = []
    public internal(set) var isPersistenceOpenFailed: Bool = false
    public internal(set) var persistenceOpenFailureReason: String?
    public internal(set) var isNetworkReachable: Bool = true
    internal var toastReceiptID: String?
    internal var undoToastDuration: Duration = .milliseconds(6_000)
    internal var undoToastHovered: Bool = false
    internal var undoToastVoiceOverActive: Bool = false
    public var isUndoToastCountdownPaused: Bool { undoToastHovered || undoToastVoiceOverActive }
    internal var completionRows: [String: FacetCompletionRow] = [:]
    @ObservationIgnored internal var completionCollapseTask: _Concurrency.Task<Void, Never>?
    public var completionReceipts: [String: String] { completionRows.mapValues(\.receipt) }
    public internal(set) var dataRevision: UInt64 = 0

    public var calendar: ViewerCalendar

    internal let serverConfig: FacetServerConfiguration
    internal let tokenStore: any ServerTokenStore
    internal let defaults: UserDefaults
    internal let urlSession: URLSession
    internal let voiceNoteUploadQueue: FacetVoiceNoteUploadQueue?
    internal let databaseFolderName: String
    internal var activeSceneIDs: Set<UUID> = []
    public var isSceneActive: Bool { !activeSceneIDs.isEmpty }
    internal var consecutiveTransientFailures: Int = 0
    @ObservationIgnored internal var pathMonitor: NWPathMonitor?
    @ObservationIgnored internal var periodicSyncTask: _Concurrency.Task<Void, Never>?
    @ObservationIgnored internal var backoffRetryTask: _Concurrency.Task<Void, Never>?
    @ObservationIgnored internal var startupTask: _Concurrency.Task<Void, Never>?
    @ObservationIgnored internal var undoDismissTask: _Concurrency.Task<Void, Never>?
    @ObservationIgnored internal var undoCountdownRemaining: Duration = .zero
    @ObservationIgnored internal var undoCountdownStartedAt: ContinuousClock.Instant?

    public convenience init() {
        let arguments = CommandLine.arguments
        let standardDefaults = UserDefaults.standard
        let uiTesting = arguments.contains(UITesting.flagArgument)
        let releaseSmoke = arguments.contains("--facet-release-smoke")
        let isolated = uiTesting || releaseSmoke

        let tokenBackend = Self.resolveTokenBackend(isolated: isolated, defaults: standardDefaults)
        let openOutcome = Self.openDefaultDatabase(
            releaseSmoke: releaseSmoke, defaults: standardDefaults)
        let uploadQueue = Self.openDefaultVoiceNoteUploadQueue(
            releaseSmoke: releaseSmoke, defaults: standardDefaults)

        self.init(
            localStore: FacetLocalStore(database: openOutcome.database),
            tokenStore: tokenBackend,
            serverConfig: FacetServerConfiguration(),
            defaults: standardDefaults,
            calendar: ViewerCalendar(),
            isIsolatedLaunch: isolated,
            voiceNoteUploadQueue: uploadQueue,
            databaseFolderName: openOutcome.folderName,
            persistenceOpenFailure: openOutcome.failureMessage
        )
    }

    public init(
        localStore: FacetLocalStore,
        tokenStore: any ServerTokenStore = InMemoryTokenStore(),
        serverConfig: FacetServerConfiguration = FacetServerConfiguration(),
        defaults: UserDefaults = .standard,
        urlSession: URLSession = .shared,
        calendar: ViewerCalendar = ViewerCalendar(),
        isIsolatedLaunch: Bool = true,
        voiceNoteUploadQueue: FacetVoiceNoteUploadQueue? = nil,
        databaseFolderName: String = "Facet",
        persistenceOpenFailure: String? = nil
    ) {
        self.localStore = localStore
        self.tokenStore = tokenStore
        self.serverConfig = serverConfig
        self.defaults = defaults
        self.voiceNoteUploadQueue = voiceNoteUploadQueue
        projectSorts = defaults.dictionary(forKey: "Facet.projectSorts") as? [String: String] ?? [:]
        projectGroups =
            defaults.dictionary(forKey: "Facet.projectGroups") as? [String: String] ?? [:]
        let layouts =
            defaults.dictionary(forKey: "Facet.projectLayouts") as? [String: String] ?? [:]
        projectLayouts = layouts.compactMapValues(FacetProjectLayout.init(rawValue:))
        self.urlSession = urlSession
        self.calendar = calendar
        self.isIsolatedLaunch = isIsolatedLaunch
        self.databaseFolderName = databaseFolderName
        self.isPersistenceOpenFailed = persistenceOpenFailure != nil
        self.persistenceOpenFailureReason = persistenceOpenFailure
        self.serverURLString = serverConfig.baseURLString()
        self.feedback = FacetFeedbackController(
            defaults: defaults,
            enabledForLaunch: !isIsolatedLaunch
        )
        refreshTokenPresence()
        refreshPendingVoiceNoteUploads()
    }

    private static func resolveTokenBackend(
        isolated: Bool,
        defaults: UserDefaults
    ) -> any ServerTokenStore {
        guard isolated else { return KeychainTokenStore() }
        let seeded = defaults.string(forKey: UITesting.authTokenDefaultsKey)
        let normalized =
            seeded?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
            ? seeded : nil
        return InMemoryTokenStore(token: normalized)
    }

    private static func openDefaultDatabase(
        releaseSmoke: Bool,
        defaults: UserDefaults
    ) -> DatabaseOpenOutcome {
        let folder =
            defaults.string(forKey: UITesting.storageFolderDefaultsKey)
            .flatMap { $0.isEmpty ? nil : $0 } ?? "Facet"
        do {
            if releaseSmoke {
                return DatabaseOpenOutcome(
                    database: try FacetSQLiteDatabase(inMemoryNamed: ":memory:"),
                    failureMessage: nil,
                    folderName: folder
                )
            }
            let dbURL = try FacetSQLiteDatabase.defaultDatabaseURL(folderName: folder)
            return DatabaseOpenOutcome(
                database: try FacetSQLiteDatabase(fileURL: dbURL),
                failureMessage: nil,
                folderName: folder
            )
        } catch {
            logger.error(
                "SQLite open failed; non-persistent mode: \(error.localizedDescription, privacy: .public)"
            )
            return DatabaseOpenOutcome(
                database: nil,
                failureMessage: error.localizedDescription,
                folderName: folder
            )
        }
    }

    internal func bumpRevision() {
        dataRevision &+= 1
    }
}
