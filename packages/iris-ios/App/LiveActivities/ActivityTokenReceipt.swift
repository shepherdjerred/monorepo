import ActivityKit
import Foundation

@MainActor
final class ActivityTokenReceipt {
    private var waiting: CheckedContinuation<Data, Error>?
    private var receive: Task<Void, Never>?
    private var timeout: Task<Void, Never>?

    func wait(for run: Activity<IrisActivityAttributes>) async throws -> Data {
        if let token = run.pushToken { return token }
        return try await withCheckedThrowingContinuation { continuation in
            waiting = continuation
            receive = Task { [weak self] in
                for await token in run.pushTokenUpdates {
                    self?.finish(.success(token))
                    return
                }
            }
            timeout = Task { [weak self] in
                do {
                    try await Task.sleep(for: .seconds(12))
                    self?.finish(
                        .failure(
                            IrisError.share(
                                "Apple hasn’t issued a Live Activity token yet. Try again.")))
                } catch is CancellationError {
                    return
                } catch {
                    self?.finish(.failure(error))
                }
            }
        }
    }

    private func finish(_ result: Result<Data, Error>) {
        receive?.cancel()
        timeout?.cancel()
        receive = nil
        timeout = nil
        waiting?.resume(with: result)
        waiting = nil
    }
}
