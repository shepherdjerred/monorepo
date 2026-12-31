// Activity's async SDK methods don't expose isolation. This controller keeps every handle on the main actor.
@preconcurrency import ActivityKit
import OSLog

@MainActor
final class LiveActivities {
    private typealias Run = Activity<IrisActivityAttributes>
    private let registration: ActivityRegistration
    private var updating = false
    private var observing: Run?
    private var tokenTask: Task<Void, Never>?
    private var stateTask: Task<Void, Never>?
    private var lastToken: Data?
    private var lastStatus: IrisRequestStatus?
    private var pendingRemovals: Set<String> = []

    init(installationID: String) {
        registration = ActivityRegistration(installationID: installationID)
    }

    var isSupported: Bool { ActivityAuthorizationInfo().areActivitiesEnabled }

    func follow(sessionID: String, messageID: String) async throws {
        guard isSupported else {
            throw IrisError.share("Allow Live Activities for Iris in Settings.")
        }
        guard !updating else {
            throw IrisError.share("Iris is already updating the followed run.")
        }
        updating = true
        defer { updating = false }

        if let run = Self.activeRun(), run.attributes.sessionId == sessionID,
            run.attributes.messageId == messageID
        {
            try await registerAndObserve(run)
            return
        }
        await endCurrent()
        let attributes = IrisActivityAttributes(sessionId: sessionID, messageId: messageID)
        let run = try Run.request(
            attributes: attributes,
            content: ActivityContent(state: .running(at: .now), staleDate: nil),
            pushType: .token)
        do {
            try await registerAndObserve(run)
        } catch {
            await run.end(nil, dismissalPolicy: .immediate)
            await remove(activityID: run.id)
            if error is URLError {
                throw IrisError.share(
                    "Couldn’t reach Iris to follow the run. Check Tailscale and try again."
                )
            }
            throw error
        }
    }

    func stop() async throws {
        guard !updating else {
            throw IrisError.share("Iris is already updating the followed run.")
        }
        updating = true
        defer { updating = false }
        await endCurrent()
    }

    func refresh() async {
        guard !updating else { return }
        updating = true
        defer { updating = false }
        for id in pendingRemovals {
            await remove(activityID: id)
        }
        guard let run = Self.activeRun() else { return }
        if observing?.id != run.id || tokenTask == nil || lastToken != run.pushToken {
            await finishTokenUpdates()
            observe(run, registeredToken: nil)
        }
    }

    func followedStatus() -> IrisRequestStatus? {
        if let run = Self.activeRun() { return Self.status(for: run) }
        return lastStatus
    }

    private static func activeRun() -> Run? {
        Run.activities.first { $0.activityState == .active || $0.activityState == .stale }
    }

    private static func status(for run: Run) -> IrisRequestStatus {
        let current = run.content.state
        let status: IrisRequestStatus.Status
        switch current.status {
        case .running: status = .running
        case .needsAttention: status = .needsAttention
        case .done: status = .done
        case .failed: status = .failed
        }
        return IrisRequestStatus(
            sessionId: run.attributes.sessionId, status: status, answer: nil,
            updatedAt: current.updatedAt, approvalRef: nil)
    }

    private func registerAndObserve(_ run: Run) async throws {
        if let lastToken, observing?.id == run.id, tokenTask != nil, run.pushToken == lastToken {
            return
        }
        await finishTokenUpdates()
        let token = try await ActivityTokenReceipt().wait(for: run)
        try await registration.register(
            activityID: run.id, attributes: run.attributes, token: token)
        observe(run, registeredToken: token)
    }

    private func observe(_ run: Run, registeredToken: Data?) {
        if observing?.id != run.id { watchActivityState(run) }
        lastToken = registeredToken
        tokenTask = Task { [weak self] in
            if let token = run.pushToken { await self?.refreshToken(token, for: run) }
            for await token in run.pushTokenUpdates {
                guard !Task.isCancelled, let self else { return }
                await self.refreshToken(token, for: run)
            }
        }
    }

    private func watchActivityState(_ run: Run) {
        stateTask?.cancel()
        observing = run
        stateTask = Task { [weak self] in
            for await state in run.activityStateUpdates {
                guard !Task.isCancelled, let self else { return }
                if state == .ended || state == .dismissed {
                    await self.ended(run)
                    return
                }
            }
        }
    }

    private func refreshToken(_ token: Data, for run: Run) async {
        guard !Task.isCancelled, observing?.id == run.id, lastToken != token else { return }
        do {
            try await registration.register(
                activityID: run.id, attributes: run.attributes, token: token)
            if observing?.id == run.id { lastToken = token }
        } catch is CancellationError {
            return
        } catch {
            Logger().error(
                "Iris Live Activity token refresh failed: \(error.localizedDescription, privacy: .private)"
            )
        }
    }

    private func ended(_ run: Run) async {
        if observing?.id == run.id {
            let status = Self.status(for: run)
            lastStatus = status.status == .done || status.status == .failed ? status : nil
            observing = nil
            lastToken = nil
            await finishTokenUpdates()
        }
        await remove(activityID: run.id)
    }

    private func endCurrent() async {
        lastStatus = nil
        observing = nil
        lastToken = nil
        stateTask?.cancel()
        stateTask = nil
        await finishTokenUpdates()
        for run in Run.activities {
            await run.end(nil, dismissalPolicy: .immediate)
            await remove(activityID: run.id)
        }
    }

    private func finishTokenUpdates() async {
        let task = tokenTask
        tokenTask = nil
        task?.cancel()
        await task?.value
    }

    private func remove(activityID: String) async {
        do {
            try await registration.unregister(activityID: activityID)
            pendingRemovals.remove(activityID)
        } catch {
            pendingRemovals.insert(activityID)
            Logger().error(
                "Iris Live Activity cleanup failed: \(error.localizedDescription, privacy: .private)"
            )
        }
    }
}
