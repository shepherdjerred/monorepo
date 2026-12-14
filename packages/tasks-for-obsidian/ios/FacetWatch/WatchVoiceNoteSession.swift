import Foundation
import OSLog
import Observation
import TaskNotesWatchBridge
import WatchConnectivity

/// Nonisolated `WCSessionDelegate` adapter forwarding Sendable payloads to `WatchVoiceNoteSession`
/// and `WatchTaskSyncTransport`.
private nonisolated final class WatchSessionDelegateProxy: NSObject, WCSessionDelegate, Sendable {
    private let taskTransport: WatchTaskSyncTransport
    private let onActivation: @Sendable (WCSessionActivationState, String?) -> Void
    private let onReachability: @Sendable (Bool) -> Void
    private let onFileTransferFinished: @Sendable (String, String?) -> Void
    private let onStatusSnapshot: @Sendable (WatchVoiceNoteStatusSnapshot) -> Void

    init(
        taskTransport: WatchTaskSyncTransport,
        onActivation: @escaping @Sendable (WCSessionActivationState, String?) -> Void,
        onReachability: @escaping @Sendable (Bool) -> Void,
        onFileTransferFinished: @escaping @Sendable (String, String?) -> Void,
        onStatusSnapshot: @escaping @Sendable (WatchVoiceNoteStatusSnapshot) -> Void
    ) {
        self.taskTransport = taskTransport
        self.onActivation = onActivation
        self.onReachability = onReachability
        self.onFileTransferFinished = onFileTransferFinished
        self.onStatusSnapshot = onStatusSnapshot
        super.init()
    }

    func session(
        _ session: WCSession,
        activationDidCompleteWith activationState: WCSessionActivationState,
        error: (any Error)?
    ) {
        let reachable = session.isReachable
        let rawContext = session.receivedApplicationContext
        let contextSnapshot = WatchVoiceNoteStatusSnapshot(applicationContext: rawContext)
        onActivation(activationState, error?.localizedDescription)
        onReachability(reachable)
        if let contextSnapshot {
            onStatusSnapshot(contextSnapshot)
        }
        if activationState == .activated {
            taskTransport.deliverContext(from: rawContext)
        }
    }

    func sessionReachabilityDidChange(_ session: WCSession) {
        onReachability(session.isReachable)
    }

    func session(
        _ session: WCSession,
        didFinish fileTransfer: WCSessionFileTransfer,
        error: (any Error)?
    ) {
        let metadata = fileTransfer.file.metadata.flatMap {
            WatchVoiceNoteTransferMetadata(transferDictionary: $0)
        }
        let transferID =
            metadata?.id ?? fileTransfer.file.fileURL.deletingPathExtension().lastPathComponent
        onFileTransferFinished(transferID, error?.localizedDescription)
    }

    func session(
        _ session: WCSession,
        didReceiveApplicationContext applicationContext: [String: Any]
    ) {
        if let snapshot = WatchVoiceNoteStatusSnapshot(applicationContext: applicationContext) {
            onStatusSnapshot(snapshot)
        }
        taskTransport.deliverContext(from: applicationContext)
    }

    func session(_ session: WCSession, didReceiveMessageData messageData: Data) {
        taskTransport.deliverCommand(messageData)
    }

    func session(
        _ session: WCSession,
        didReceiveMessageData messageData: Data,
        replyHandler: @escaping (Data) -> Void
    ) {
        taskTransport.deliverCommand(messageData)
        replyHandler(Data())
    }
}

/// `@Observable @MainActor` WatchConnectivity session managing the durable Watch pending queue
/// and receiving voice note status snapshots from iPhone.
@Observable
@MainActor
final class WatchVoiceNoteSession {
    private static let logger = Logger(
        subsystem: "org.reactjs.native.example.TasksForObsidian.watchkitapp",
        category: "WatchVoiceNoteSession"
    )
    private static let maxRecentNotes = 10

    private(set) var pendingNotes: [WatchVoiceNoteTransferMetadata] = []
    private(set) var recentNotes: [WatchVoiceNoteStatusItem] = []
    private(set) var isReachable = false
    private(set) var activationState: WCSessionActivationState = .notActivated
    private(set) var lastErrorMessage: String?

    var pendingCount: Int { pendingNotes.count }

    let taskSyncTransport = WatchTaskSyncTransport()

    private var pendingStore: WatchVoiceNotePendingStore?
    private var delegateProxy: WatchSessionDelegateProxy?
    private var activated = false

    init() {
        _ = ensurePendingStore()
        refreshPendingNotes()
    }

    func activate() {
        refreshPendingNotes()
        guard !activated, WCSession.isSupported() else { return }
        activated = true

        let proxy = WatchSessionDelegateProxy(
            taskTransport: taskSyncTransport,
            onActivation: { [weak self] state, errorDescription in
                Task { @MainActor in
                    self?.handleActivation(state: state, errorDescription: errorDescription)
                }
            },
            onReachability: { [weak self] reachable in
                Task { @MainActor in
                    self?.isReachable = reachable
                    if reachable {
                        self?.dispatchPendingTransfers()
                    }
                }
            },
            onFileTransferFinished: { [weak self] transferID, errorDescription in
                Task { @MainActor in
                    self?.handleTransferFinished(
                        transferID: transferID,
                        errorDescription: errorDescription
                    )
                }
            },
            onStatusSnapshot: { [weak self] snapshot in
                Task { @MainActor in
                    self?.applyStatusSnapshot(snapshot)
                }
            }
        )
        delegateProxy = proxy

        let session = WCSession.default
        session.delegate = proxy
        session.activate()

        if let existingSnapshot = WatchVoiceNoteStatusSnapshot(
            applicationContext: session.receivedApplicationContext
        ) {
            applyStatusSnapshot(existingSnapshot)
        }
    }

    @discardableResult
    func enqueueAndTransfer(
        id: String,
        fileURL: URL,
        durationSeconds: Double,
        recordedAt: Date
    ) -> Bool {
        let metadata = WatchVoiceNoteTransferMetadata(
            id: id,
            recordedAt: ISO8601DateFormatter().string(from: recordedAt),
            durationSeconds: durationSeconds,
            sourceDevice: "Apple Watch",
            audioMimeType: "audio/mp4",
            fileName: fileURL.lastPathComponent
        )
        guard let store = ensurePendingStore() else {
            lastErrorMessage = lastErrorMessage ?? "Unable to access local Watch storage."
            return false
        }
        do {
            try store.saveMetadata(metadata)
            lastErrorMessage = nil
        } catch {
            Self.logger.error(
                "Failed to persist watch voice note metadata: \(error.localizedDescription, privacy: .public)"
            )
            lastErrorMessage = error.localizedDescription
            return false
        }
        refreshPendingNotes()
        dispatchPendingTransfers()
        return true
    }

    func retryPendingTransfers() {
        lastErrorMessage = nil
        refreshPendingNotes()
        dispatchPendingTransfers()
    }

    private func handleActivation(
        state: WCSessionActivationState,
        errorDescription: String?
    ) {
        activationState = state
        if let errorDescription {
            Self.logger.error(
                "WatchConnectivity activation error: \(errorDescription, privacy: .public)"
            )
            lastErrorMessage = errorDescription
            return
        }
        if state == .activated {
            dispatchPendingTransfers()
        }
    }

    private func handleTransferFinished(transferID: String, errorDescription: String?) {
        if let errorDescription {
            Self.logger.error(
                "Watch file transfer failed for \(transferID, privacy: .public): \(errorDescription, privacy: .public)"
            )
            lastErrorMessage = errorDescription
            refreshPendingNotes()
            return
        }

        guard let store = pendingStore else { return }
        do {
            try store.remove(id: transferID)
            lastErrorMessage = nil
        } catch {
            let description = error.localizedDescription
            Self.logger.error(
                "Remove delivered recording \(transferID, privacy: .public) failed: \(description, privacy: .public)"
            )
            lastErrorMessage = error.localizedDescription
        }
        refreshPendingNotes()
    }

    private func applyStatusSnapshot(_ snapshot: WatchVoiceNoteStatusSnapshot) {
        recentNotes = Array(snapshot.items.prefix(Self.maxRecentNotes))
    }

    private func ensurePendingStore() -> WatchVoiceNotePendingStore? {
        if let pendingStore {
            return pendingStore
        }
        do {
            let directory = try WatchVoiceNotePendingStore.defaultDirectoryURL()
            let store = try WatchVoiceNotePendingStore(directory: directory)
            pendingStore = store
            return store
        } catch {
            Self.logger.error(
                "Pending watch store init failed: \(error.localizedDescription, privacy: .public)"
            )
            lastErrorMessage = error.localizedDescription
            return nil
        }
    }

    private func refreshPendingNotes() {
        guard let store = ensurePendingStore() else {
            pendingNotes = []
            return
        }
        do {
            pendingNotes = try store.listPending()
        } catch {
            Self.logger.error(
                "Failed to read pending watch recordings: \(error.localizedDescription, privacy: .public)"
            )
            lastErrorMessage = error.localizedDescription
        }
    }

    private func dispatchPendingTransfers() {
        guard
            let store = pendingStore,
            WCSession.isSupported()
        else {
            return
        }
        let session = WCSession.default
        guard session.activationState == .activated else { return }

        var inFlightIDs: Set<String> = []
        for transfer in session.outstandingFileTransfers {
            let metadata = transfer.file.metadata.flatMap {
                WatchVoiceNoteTransferMetadata(transferDictionary: $0)
            }
            let existingID =
                metadata?.id ?? transfer.file.fileURL.deletingPathExtension().lastPathComponent
            inFlightIDs.insert(existingID)
        }

        for item in pendingNotes.reversed() {
            guard !inFlightIDs.contains(item.id) else { continue }
            let audioURL = store.audioFileURL(for: item.id)
            guard FileManager.default.fileExists(atPath: audioURL.path) else {
                do {
                    try store.remove(id: item.id)
                } catch {
                    let description = error.localizedDescription
                    Self.logger.error(
                        "Prune missing audio \(item.id, privacy: .public) failed: \(description, privacy: .public)"
                    )
                }
                continue
            }
            session.transferFile(audioURL, metadata: item.toTransferDictionary())
        }
    }
}
