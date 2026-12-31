import Foundation
import WatchConnectivity

@MainActor
final class IrisWatchRelay: NSObject, WCSessionDelegate {
    static let shared = IrisWatchRelay()
    private var followedRun: @MainActor () -> IrisRequestStatus? = { nil }

    func activate(followedRun: @escaping @MainActor () -> IrisRequestStatus? = { nil }) {
        self.followedRun = followedRun
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    nonisolated func session(
        _ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState,
        error: (any Error)?
    ) {}

    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}

    nonisolated func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }

    nonisolated func session(_ session: WCSession, didReceiveMessageData messageData: Data) {
        Task { @MainActor in
            await respond(to: messageData)
        }
    }

    private func respond(to data: Data) async {
        do {
            let frame = try JSONDecoder().decode(IrisWatchRequestFrame.self, from: data)
            let reply: IrisWatchReply
            do {
                reply = try await handle(frame.command)
            } catch {
                reply = .unavailable(IrisVoiceSender.message(for: error))
            }
            let response = IrisWatchReplyFrame(correlationID: frame.correlationID, reply: reply)
            WCSession.default.sendMessageData(
                try JSONEncoder().encode(response), replyHandler: nil, errorHandler: nil)
        } catch {
            // Without a decodable correlation ID the watch times out and can retry.
        }
    }

    private func handle(_ command: IrisWatchCommand) async throws -> IrisWatchReply {
        switch command {
        case .send(let submission):
            guard submission.destination == "home", submission.streamID == nil else {
                return .unavailable("Open Iris on your iPhone to choose another destination.")
            }
            do {
                return .sent(sessionID: try await IrisVoiceSender.send(submission))
            } catch IrisError.rejected(409, _) {
                return .unavailable("Home is busy. Try again later or open Iris on your iPhone.")
            }
        case .status(let id):
            return .status(try await IrisClient().requestStatus(id))
        case .followedRun:
            return .status(followedRun())
        }
    }
}
