import Foundation
import WatchConnectivity

@MainActor
final class WatchConnection: NSObject, WCSessionDelegate {
    private struct Waiter {
        let reply: CheckedContinuation<IrisWatchReply, Error>
        let timeout: Task<Void, Never>
    }

    private var session: WCSession?
    private var pending: [UUID: Waiter] = [:]

    func activate() {
        guard session == nil, WCSession.isSupported() else { return }
        let paired = WCSession.default
        paired.delegate = self
        paired.activate()
        session = paired
    }

    func send(_ command: IrisWatchCommand) async throws -> IrisWatchReply {
        guard let session, session.isReachable else { throw WatchConnectionError.unreachable }
        let id = UUID()
        let data = try JSONEncoder().encode(
            IrisWatchRequestFrame(correlationID: id, command: command))
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let timeout = Task { [weak self] in
                    do {
                        try await Task.sleep(for: .seconds(20))
                        self?.complete(id, with: .failure(WatchConnectionError.timedOut))
                    } catch is CancellationError {
                        return
                    } catch {
                        self?.complete(id, with: .failure(error))
                    }
                }
                pending[id] = Waiter(reply: continuation, timeout: timeout)
                session.sendMessageData(data, replyHandler: nil) { [weak self] error in
                    let failure: WatchConnectionError =
                        (error as? WCError)?.code == .payloadTooLarge
                        ? .rejected("Shorten your draft and try again.") : .unreachable
                    Task { @MainActor in
                        self?.complete(id, with: .failure(failure))
                    }
                }
            }
        } onCancel: {
            Task { @MainActor in self.complete(id, with: .failure(CancellationError())) }
        }
    }

    private func complete(_ id: UUID, with result: Result<IrisWatchReply, Error>) {
        guard let waiter = pending.removeValue(forKey: id) else { return }
        waiter.timeout.cancel()
        waiter.reply.resume(with: result)
    }

    nonisolated func session(_ session: WCSession, didReceiveMessageData messageData: Data) {
        Task { @MainActor in
            do {
                let frame = try JSONDecoder().decode(IrisWatchReplyFrame.self, from: messageData)
                complete(frame.correlationID, with: .success(frame.reply))
            } catch {
                // An unrecognized reply cannot safely complete any current request.
            }
        }
    }

    nonisolated func session(
        _ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState,
        error: (any Error)?
    ) {}
}

enum WatchConnectionError: LocalizedError {
    case unreachable, timedOut, invalidReply
    case rejected(String)

    var errorDescription: String? {
        switch self {
        case .unreachable: "Can’t reach your iPhone. Bring it nearby and try again."
        case .timedOut: "Iris didn’t reply in time. Try again."
        case .invalidReply: "Iris returned an unexpected response. Try again."
        case .rejected(let message): message
        }
    }
}
