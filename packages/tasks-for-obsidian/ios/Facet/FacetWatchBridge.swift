import Foundation
import OSLog
import TaskNotesFacetUI
import TaskNotesKit
import TaskNotesWatchBridge
import WatchConnectivity

/// Errors raised while receiving voice note transfers from Apple Watch.
nonisolated enum FacetWatchBridgeError: Error, LocalizedError, Sendable, Equatable {
    case missingTransferMetadata
    case invalidTransferMetadata

    var errorDescription: String? {
        switch self {
        case .missingTransferMetadata:
            "Watch voice note transfer did not include metadata."
        case .invalidTransferMetadata:
            "Watch voice note transfer metadata was malformed."
        }
    }
}

/// Nonisolated `WCSessionDelegate` adapter that synchronously copies incoming Watch audio files
/// into `FacetVoiceNoteUploadQueue` before returning control to WatchConnectivity.
private nonisolated final class IOSWatchSessionDelegateProxy: NSObject, WCSessionDelegate, Sendable
{
    private static let logger = Logger(
        subsystem: "org.reactjs.native.example.TasksForObsidian",
        category: "WatchConnectivity"
    )

    private let taskTransport: FacetIOSWatchTransport
    private let onActivation: @Sendable (WCSessionActivationState, String?) -> Void
    private let onWatchStateChanged: @Sendable () -> Void
    private let onFileIngested: @Sendable (FacetPendingVoiceNoteUpload) -> Void
    private let onFileIngestFailed: @Sendable (String) -> Void

    init(
        taskTransport: FacetIOSWatchTransport,
        onActivation: @escaping @Sendable (WCSessionActivationState, String?) -> Void,
        onWatchStateChanged: @escaping @Sendable () -> Void,
        onFileIngested: @escaping @Sendable (FacetPendingVoiceNoteUpload) -> Void,
        onFileIngestFailed: @escaping @Sendable (String) -> Void
    ) {
        self.taskTransport = taskTransport
        self.onActivation = onActivation
        self.onWatchStateChanged = onWatchStateChanged
        self.onFileIngested = onFileIngested
        self.onFileIngestFailed = onFileIngestFailed
        super.init()
    }

    func session(
        _ session: WCSession,
        activationDidCompleteWith activationState: WCSessionActivationState,
        error: (any Error)?
    ) {
        if activationState == .activated {
            taskTransport.deliverContext(from: session.receivedApplicationContext)
        }
        onActivation(activationState, error?.localizedDescription)
    }

    func sessionDidBecomeInactive(_ session: WCSession) {
        Self.logger.info("WatchConnectivity session became inactive.")
    }

    func sessionDidDeactivate(_ session: WCSession) {
        Self.logger.info("WatchConnectivity session deactivated; reactivating.")
        session.activate()
    }

    func sessionWatchStateDidChange(_ session: WCSession) {
        onWatchStateChanged()
    }

    func session(
        _ session: WCSession,
        didReceiveApplicationContext applicationContext: [String: Any]
    ) {
        taskTransport.deliverContext(from: applicationContext)
    }

    func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
        taskTransport.deliverUserInfo(userInfo)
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

    func session(_ session: WCSession, didReceive file: WCSessionFile) {
        // CRITICAL: WatchConnectivity deletes `file.fileURL` immediately after this delegate
        // method returns, so synchronously enqueue into the app-private upload queue first.
        do {
            guard let metadataDict = file.metadata else {
                throw FacetWatchBridgeError.missingTransferMetadata
            }
            let queueURL = try FacetVoiceNoteUploadQueue.defaultQueueURL()
            let queue = try FacetVoiceNoteUploadQueue(directory: queueURL)
            let pending = try FacetWatchBridge.ingestReceivedFile(
                at: file.fileURL,
                transferMetadata: metadataDict,
                into: queue
            )
            onFileIngested(pending)
        } catch {
            Self.logger.error(
                "Failed to ingest Apple Watch voice note file: \(error.localizedDescription, privacy: .public)"
            )
            onFileIngestFailed(error.localizedDescription)
        }
    }
}

/// Manages iOS `WatchConnectivity` activation, durable Watch file ingestion into
/// `FacetVoiceNoteUploadQueue`, and application-context status snapshots pushed back to Watch.
@MainActor
final class FacetWatchBridge {
    static let shared = FacetWatchBridge()

    private static let logger = Logger(
        subsystem: "org.reactjs.native.example.TasksForObsidian",
        category: "FacetWatchBridge"
    )
    private nonisolated static let maxSnapshotItems = 10

    let taskSyncTransport = FacetIOSWatchTransport()

    private weak var store: FacetStore?
    private var delegateProxy: IOSWatchSessionDelegateProxy?
    private var activated = false
    private var lastPushedItems: [WatchVoiceNoteStatusItem] = []

    private init() {}

    func install(store: FacetStore) {
        self.store = store
        guard !store.isIsolatedLaunch else { return }
        guard !activated, WCSession.isSupported() else { return }
        activated = true

        let proxy = IOSWatchSessionDelegateProxy(
            taskTransport: taskSyncTransport,
            onActivation: { [weak self] state, errorDescription in
                _Concurrency.Task { @MainActor in
                    self?.handleActivation(state: state, errorDescription: errorDescription)
                }
            },
            onWatchStateChanged: { [weak self] in
                _Concurrency.Task { @MainActor in
                    self?.pushCurrentStoreSnapshot(force: true)
                }
            },
            onFileIngested: { [weak self] pendingUpload in
                _Concurrency.Task { @MainActor in
                    await self?.handleIngestedWatchUpload(pendingUpload)
                }
            },
            onFileIngestFailed: { [weak self] message in
                _Concurrency.Task { @MainActor in
                    Self.logger.error(
                        "Watch voice note ingest failed: \(message, privacy: .public)"
                    )
                    self?.pushCurrentStoreSnapshot(force: false)
                }
            }
        )
        delegateProxy = proxy

        let session = WCSession.default
        session.delegate = proxy
        session.activate()
    }

    nonisolated static func ingestReceivedFile(
        at fileURL: URL,
        transferMetadata: [String: Any],
        into queue: FacetVoiceNoteUploadQueue
    ) throws -> FacetPendingVoiceNoteUpload {
        guard let decoded = WatchVoiceNoteTransferMetadata(transferDictionary: transferMetadata)
        else {
            throw FacetWatchBridgeError.invalidTransferMetadata
        }
        let upload = FacetPendingVoiceNoteUpload(
            id: decoded.id,
            recordedAt: decoded.recordedAt,
            durationSeconds: decoded.durationSeconds,
            sourceDevice: decoded.sourceDevice,
            audioMimeType: decoded.audioMimeType,
            fileName: decoded.fileName
        )
        return try queue.enqueue(audioURL: fileURL, metadata: upload)
    }

    nonisolated static func buildStatusSnapshot(
        voiceNotes: [VoiceNote],
        pendingUploads: [FacetPendingVoiceNoteUpload],
        now: Date = Date(),
        limit: Int = maxSnapshotItems
    ) -> WatchVoiceNoteStatusSnapshot {
        var seenIDs: Set<String> = []
        var items: [WatchVoiceNoteStatusItem] = []
        items.reserveCapacity(min(limit, pendingUploads.count + voiceNotes.count))

        for item in statusItems(fromPending: pendingUploads)
        where seenIDs.insert(item.id).inserted {
            items.append(item)
        }
        for item in statusItems(fromVoiceNotes: voiceNotes)
        where seenIDs.insert(item.id).inserted {
            items.append(item)
        }

        let bounded = Array(
            items
                .sorted { lhs, rhs in
                    lhs.recordedAt != rhs.recordedAt
                        ? lhs.recordedAt > rhs.recordedAt
                        : lhs.id > rhs.id
                }
                .prefix(max(0, limit))
        )

        return WatchVoiceNoteStatusSnapshot(
            items: bounded,
            updatedAt: ISO8601DateFormatter().string(from: now)
        )
    }

    private nonisolated static func statusItems(
        fromPending pendingUploads: [FacetPendingVoiceNoteUpload]
    ) -> [WatchVoiceNoteStatusItem] {
        pendingUploads
            .sorted { lhs, rhs in
                lhs.recordedAt != rhs.recordedAt
                    ? lhs.recordedAt > rhs.recordedAt
                    : lhs.id > rhs.id
            }
            .map { upload in
                WatchVoiceNoteStatusItem(
                    id: upload.id,
                    title: "Uploading Voice Note",
                    statusRaw: VoiceNoteStatus.pending.rawValue,
                    recordedAt: upload.recordedAt
                )
            }
    }

    private nonisolated static func statusItems(
        fromVoiceNotes voiceNotes: [VoiceNote]
    ) -> [WatchVoiceNoteStatusItem] {
        voiceNotes
            .filter { !$0.is_deleted }
            .sorted { lhs, rhs in
                lhs.recorded_at != rhs.recorded_at
                    ? lhs.recorded_at > rhs.recorded_at
                    : lhs.id > rhs.id
            }
            .map { note in
                let trimmedTitle = note.title.trimmingCharacters(in: .whitespacesAndNewlines)
                return WatchVoiceNoteStatusItem(
                    id: note.id,
                    title: trimmedTitle.isEmpty ? "Voice Note" : trimmedTitle,
                    statusRaw: note.status.rawValue,
                    recordedAt: note.recorded_at
                )
            }
    }

    func pushStatusSnapshot(
        voiceNotes: [VoiceNote],
        pendingUploads: [FacetPendingVoiceNoteUpload],
        force: Bool = false
    ) {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        guard
            session.activationState == .activated,
            session.isPaired,
            session.isWatchAppInstalled
        else {
            return
        }

        let snapshot = Self.buildStatusSnapshot(
            voiceNotes: voiceNotes,
            pendingUploads: pendingUploads
        )
        guard force || lastPushedItems != snapshot.items else { return }

        do {
            try taskSyncTransport.updateVoiceNoteSnapshot(snapshot)
            lastPushedItems = snapshot.items
        } catch {
            Self.logger.error(
                "Failed to push Watch voice note status snapshot: \(error.localizedDescription, privacy: .public)"
            )
        }
    }

    private func handleActivation(
        state: WCSessionActivationState,
        errorDescription: String?
    ) {
        if let errorDescription {
            Self.logger.error(
                "iOS WatchConnectivity activation failed: \(errorDescription, privacy: .public)"
            )
            return
        }
        if state == .activated {
            pushCurrentStoreSnapshot(force: true)
        }
    }

    private func handleIngestedWatchUpload(_ upload: FacetPendingVoiceNoteUpload) async {
        Self.logger.info(
            "Ingested Apple Watch voice note \(upload.id, privacy: .public) into upload queue."
        )
        guard let activeStore = store else { return }
        await activeStore.start()
        activeStore.refreshPendingVoiceNoteUploads()
        _ = await activeStore.drainPendingVoiceNoteUploads()

        if !activeStore.pendingVoiceNoteUploads.isEmpty {
            do {
                try FacetBackgroundTasks.schedule()
            } catch {
                Self.logger.error(
                    "Failed to schedule background upload retry: \(error.localizedDescription, privacy: .public)"
                )
            }
        } else if activeStore.hasConfiguredToken {
            _ = await activeStore.runBackgroundSync()
        }

        pushStatusSnapshot(
            voiceNotes: activeStore.activeVoiceNotes,
            pendingUploads: activeStore.pendingVoiceNoteUploads,
            force: true
        )
    }

    private func pushCurrentStoreSnapshot(force: Bool) {
        guard let activeStore = store, !activeStore.isIsolatedLaunch else { return }
        pushStatusSnapshot(
            voiceNotes: activeStore.activeVoiceNotes,
            pendingUploads: activeStore.pendingVoiceNoteUploads,
            force: force
        )
    }
}
