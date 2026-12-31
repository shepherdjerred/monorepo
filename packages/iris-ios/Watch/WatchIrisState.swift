import Foundation
import Observation

@Observable
@MainActor
final class WatchIrisState {
    var draft = IrisVoiceDraft()
    private(set) var requestID: UUID?
    private(set) var threadID: String?
    private(set) var status: IrisRequestStatus?
    private(set) var sending = false
    private(set) var checking = false
    private(set) var deliveryError: String?
    private(set) var statusError: String?
    private(set) var diskError: String?

    private let connection = WatchConnection()
    private var storage: URL?
    private var loaded = false
    private var fixture = false

    private struct Snapshot: Codable {
        var draft: IrisVoiceDraft
        var requestID: UUID?
        var threadID: String?
        var lastStatus: IrisRequestStatus?
    }

    func start() {
        guard !loaded else { return }
        loaded = true
        #if DEBUG && targetEnvironment(simulator)
            if ProcessInfo.processInfo.arguments.contains("--iris-fixture-watch") {
                fixture = true
                requestID = UUID()
                threadID = "home"
                status = Self.example
                return
            }
        #endif
        connection.activate()
        do {
            let directory = try FileManager.default.url(
                for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil,
                create: true)
            let location = directory.appending(path: "IrisWatchDraft.json")
            do {
                let snapshot = try JSONDecoder().decode(
                    Snapshot.self, from: Data(contentsOf: location))
                draft = snapshot.draft
                requestID = snapshot.requestID
                threadID = snapshot.threadID
                status = snapshot.lastStatus
            } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
                // The first launch has no saved draft.
            }
            storage = location
        } catch {
            diskError = "Couldn’t read the saved Iris draft."
        }
    }

    func saveDraft() {
        do {
            try save()
        } catch {
            diskError = "Couldn’t save the Iris draft."
        }
    }

    func submit() async -> Bool {
        guard !sending, draft.canSend else { return false }
        sending = true
        deliveryError = nil
        defer { sending = false }

        let submission = draft.submission()
        do {
            try save()
        } catch {
            diskError = "Couldn’t save the Iris draft."
            return false
        }
        do {
            let reply = try await sendCommand(.send(submission))
            guard case .sent(let sessionID) = reply else { throw WatchConnectionError.invalidReply }
            requestID = submission.id
            threadID = sessionID
            draft = IrisVoiceDraft()
            status = nil
            statusError = nil
            saveDraft()
            return true
        } catch {
            deliveryError = error.localizedDescription
            return false
        }
    }

    func refresh() async {
        guard !checking, !sending else { return }
        checking = true
        defer { checking = false }
        let id = requestID
        do {
            let reply = try await sendCommand(id.map(IrisWatchCommand.status) ?? .followedRun)
            guard requestID == id else { return }
            guard case .status(let state) = reply else { throw WatchConnectionError.invalidReply }
            if status != state {
                status = state
                saveDraft()
            }
            statusError = nil
        } catch {
            guard requestID == id else { return }
            statusError = error.localizedDescription
        }
    }

    private func sendCommand(_ command: IrisWatchCommand) async throws -> IrisWatchReply {
        #if DEBUG && targetEnvironment(simulator)
            if fixture {
                switch command {
                case .send: return .sent(sessionID: "home")
                case .status, .followedRun: return .status(Self.example)
                }
            }
        #endif
        let reply = try await connection.send(command)
        if case .unavailable(let message) = reply { throw WatchConnectionError.rejected(message) }
        return reply
    }

    private func save() throws {
        #if DEBUG && targetEnvironment(simulator)
            if fixture { return }
        #endif
        guard let storage else { throw WatchConnectionError.invalidReply }
        let lastStatus = status.map {
            IrisRequestStatus(
                sessionId: $0.sessionId, status: $0.status, answer: nil, updatedAt: $0.updatedAt,
                approvalRef: nil)
        }
        let snapshot = Snapshot(
            draft: draft, requestID: requestID, threadID: threadID, lastStatus: lastStatus)
        try JSONEncoder().encode(snapshot).write(
            to: storage, options: [.atomic, .completeFileProtection])
        diskError = nil
    }

    #if DEBUG && targetEnvironment(simulator)
        private static let example = IrisRequestStatus(
            sessionId: "home", status: .done, answer: "All three scheduled backups finished.",
            updatedAt: Date.now.ISO8601Format(), approvalRef: nil)
    #endif
}
