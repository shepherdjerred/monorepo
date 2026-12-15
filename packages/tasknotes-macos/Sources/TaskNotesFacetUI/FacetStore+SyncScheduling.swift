public import Foundation
import Network
import OSLog
import TaskNotesKit

extension FacetStore {
    internal static let periodicPollInterval: Duration = .seconds(45)
    internal static let backoffBaseSeconds: Double = 2.0
    internal static let backoffMaxSeconds: Double = 60.0
    private static let defaultSceneID = UUID()

    /// Returns whether a sync failure is transient and eligible for bounded exponential backoff.
    /// Authentication/authorization failures (401/403) and other permanent 4xx errors are skipped.
    public static func isRetryableSyncError(_ error: any Error) -> Bool {
        if let apiError = error as? FacetAPIError {
            switch apiError {
            case .badServerResponse(let statusCode, _):
                if statusCode == 401 || statusCode == 403 {
                    return false
                }
                return statusCode == -1 || statusCode == 408 || statusCode == 429
                    || (500...599).contains(statusCode)
            case .invalidURL, .decodingError:
                return false
            }
        }
        if let urlError = error as? URLError {
            return urlError.code != .cancelled
        }
        return false
    }

    /// Bounded exponential backoff delay: 2s, 4s, 8s, 16s, 32s, capped at 60s.
    public static func backoffDelay(forAttempt attempt: Int) -> Duration {
        guard attempt > 0 else { return .seconds(0) }
        let exponent = min(attempt - 1, 6)
        let seconds = min(backoffBaseSeconds * pow(2.0, Double(exponent)), backoffMaxSeconds)
        return .seconds(seconds)
    }

    /// Updates foreground scene activity for a specific window/scene, keeping periodic polling
    /// and retries active while at least one scene remains active.
    public func setSceneActive(_ active: Bool, sceneID: UUID) {
        if active {
            activeSceneIDs.insert(sceneID)
        } else {
            activeSceneIDs.remove(sceneID)
        }
        guard !isIsolatedLaunch else { return }
        if isSceneActive {
            startReachabilityMonitorIfNeeded()
            startPeriodicSyncIfNeeded()
        } else {
            stopPeriodicAndBackoffTasks()
        }
    }

    /// Updates foreground scene activity, starting/stopping periodic polling and reachability.
    public func setSceneActive(_ active: Bool) {
        setSceneActive(active, sceneID: Self.defaultSceneID)
    }

    internal func startReachabilityMonitorIfNeeded() {
        guard !isIsolatedLaunch, pathMonitor == nil else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let reachable = path.status == .satisfied
            _Concurrency.Task { @MainActor [weak self] in
                self?.handleReachabilityChange(reachable)
            }
        }
        monitor.start(queue: DispatchQueue(label: "red.sjer.facet.reachability", qos: .utility))
        pathMonitor = monitor
    }

    internal func handleReachabilityChange(_ reachable: Bool) {
        let wasReachable = isNetworkReachable
        isNetworkReachable = reachable
        if reachable && !wasReachable {
            resetSyncBackoff()
            if hasConfiguredToken && !isPersistenceDegraded {
                _Concurrency.Task { @MainActor [weak self] in
                    await self?.syncNow()
                }
            }
        }
    }

    private func startPeriodicSyncIfNeeded() {
        guard periodicSyncTask == nil else { return }
        let interval = Self.periodicPollInterval
        periodicSyncTask = _Concurrency.Task { @MainActor [weak self] in
            while !_Concurrency.Task.isCancelled {
                do {
                    try await _Concurrency.Task.sleep(for: interval)
                } catch {
                    return
                }
                guard let self, !_Concurrency.Task.isCancelled else { return }
                guard self.isSceneActive, self.isNetworkReachable,
                    self.hasConfiguredToken, !self.isPersistenceDegraded,
                    !self.localStore.isSyncing, self.backoffRetryTask == nil
                else { continue }
                await self.syncNow()
            }
        }
    }

    internal func stopPeriodicAndBackoffTasks() {
        periodicSyncTask?.cancel()
        periodicSyncTask = nil
        backoffRetryTask?.cancel()
        backoffRetryTask = nil
    }

    internal func resetSyncBackoff() {
        consecutiveTransientFailures = 0
        backoffRetryTask?.cancel()
        backoffRetryTask = nil
    }

    internal func handleSyncFailure(_ error: any Error) {
        guard !isIsolatedLaunch, isSceneActive, isNetworkReachable,
            hasConfiguredToken, !isPersistenceDegraded
        else { return }
        guard Self.isRetryableSyncError(error) else {
            resetSyncBackoff()
            return
        }
        consecutiveTransientFailures += 1
        let delay = Self.backoffDelay(forAttempt: consecutiveTransientFailures)
        backoffRetryTask?.cancel()
        backoffRetryTask = _Concurrency.Task { @MainActor [weak self] in
            do {
                try await _Concurrency.Task.sleep(for: delay)
            } catch {
                return
            }
            guard let self, !_Concurrency.Task.isCancelled else { return }
            self.backoffRetryTask = nil
            guard self.isSceneActive, self.isNetworkReachable,
                self.hasConfiguredToken, !self.isPersistenceDegraded
            else { return }
            await self.syncNow()
        }
    }
}
