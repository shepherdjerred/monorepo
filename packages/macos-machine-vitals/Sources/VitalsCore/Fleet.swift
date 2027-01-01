import AppKit
import Foundation
import Observation

package enum FleetSources {
    package static func sample(_ host: Host) async throws -> HostSample {
        switch host {
        case .torvalds, .liskov: try await PrometheusCollector().sample(host)
        case .windows: try await WindowsCollector().sample()
        case .macbook, .karpathy, .jobs: try await MacCollector().sample(host)
        }
    }

    package static func processes(_ host: Host, pids: [Int] = []) async throws -> [ProcessSample] {
        switch host {
        case .windows: try await WindowsCollector().processes(pids: pids)
        case .macbook, .karpathy, .jobs: try await MacCollector().processes(host, pids: pids)
        case .torvalds, .liskov: []
        }
    }
}

@MainActor @Observable
package final class Fleet {
    package private(set) var statuses: [Host: HostStatus] = [:]
    package private(set) var histories: [Host: [HistoryPoint]] = [:]
    package private(set) var recentHistory: [Host: [HistoryPoint]] = [:]
    package private(set) var diagnosticHistories: [Host: [DiagnosticPoint]] = [:]
    package private(set) var activitySampledAt: [Host: Date] = [:]
    package private(set) var processes: [Host: [ProcessSample]] = [:]
    package private(set) var workloads: [Host: [Workload]] = [:]
    package private(set) var tracked: [TrackedProcess] = []
    package private(set) var ended: Set<TrackedProcess> = []
    package private(set) var processHistory: [TrackedProcess: [ProcessPoint]] = [:]
    package private(set) var inspectorErrors: [Host: String] = [:]
    package private(set) var backfillErrors: [Host: String] = [:]
    package private(set) var inspected: Host?
    package private(set) var historyError: String?
    package private(set) var isRefreshing = false
    @ObservationIgnored private var store: HistoryStore?
    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored private var wakeObserver: NSObjectProtocol?
    @ObservationIgnored private var needsWakeRefresh = false
    @ObservationIgnored private var refreshingHosts: Set<Host> = []
    @ObservationIgnored private var refreshingDetails: Set<Host> = []
    @ObservationIgnored private var refreshingHistory: Set<Host> = []
    @ObservationIgnored private var lastBackfill: [Host: Date] = [:]
    @ObservationIgnored private var activityHost: Host?
    private var findingTrackers: [Host: FindingTracker] = [:]

    package init() {
        do {
            let root = try FileManager.default.url(
                for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil,
                create: true
            )
            let directory = root.appending(path: "Machine Vitals", directoryHint: .isDirectory)
            try FileManager.default.createDirectory(
                at: directory, withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
            let opened = try HistoryStore(path: directory.appending(path: "history.sqlite3").path)
            try opened.prune(now: .now)
            tracked = try opened.tracked()
            store = opened
            for host in Host.allCases {
                recentHistory[host] = try opened.history(host, now: .now, duration: 900)
            }
        } catch {
            historyError = error.localizedDescription
        }
    }

    package func start() {
        guard loop == nil else { return }
        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.needsWakeRefresh = self.isRefreshing
                await self.refresh()
            }
        }
        loop = Task { [weak self] in
            while !Task.isCancelled {
                let next = ContinuousClock.now.advanced(by: .seconds(30))
                guard let self else { return }
                await self.refresh()
                do {
                    try await ContinuousClock().sleep(until: next)
                } catch {
                    return
                }
            }
        }
    }

    package func inspect(_ host: Host?) {
        guard host != inspected else { return }
        inspected = host
        histories.removeAll(keepingCapacity: true)
        diagnosticHistories.removeAll(keepingCapacity: true)
        processHistory.removeAll(keepingCapacity: true)
        guard let host else { return }
        restoreHistory(for: host)
        Task { await backfillIfNeeded(host) }
    }

    package func showActivity(_ host: Host?) {
        guard host != activityHost else { return }
        activityHost = host
        if let host {
            Task { await refreshDetails(host) }
        }
    }

    package func findings(for host: Host, at now: Date) -> [Finding] {
        (findingTrackers[host] ?? FindingTracker()).findings(
            for: statuses[host] ?? HostStatus(), now: now
        )
    }

    package func refresh() async {
        guard !isRefreshing else { return }
        isRefreshing = true
        defer {
            isRefreshing = false
            if needsWakeRefresh {
                needsWakeRefresh = false
                Task { await refresh() }
            }
        }
        let toolkitOverview: [Host: HostSample]
        do {
            toolkitOverview = try await ToolkitVitalsCollector().sampleAll()
        } catch let error as NSError {
            _ = error
            toolkitOverview = [:]
        }
        await withTaskGroup(of: Void.self) { group in
            for host in Host.allCases {
                let preloaded = inspected == host ? nil : toolkitOverview[host]
                group.addTask { await self.refreshHost(host, preloaded: preloaded) }
                if activityHost == host
                    || tracked.contains(where: { $0.host == host && !ended.contains($0) })
                {
                    group.addTask { await self.refreshDetails(host) }
                }
            }
            if let inspected { group.addTask { await self.backfillIfNeeded(inspected) } }
        }
        if let store { withStorage { try store.prune(now: .now) } }
    }

    package func track(_ sample: ProcessSample, on host: Host, sampledAt: Date) {
        guard let identity = sample.identity(on: host), !tracked.contains(identity) else { return }
        guard let store else { return }
        withStorage {
            try store.track(identity)
            tracked.append(identity)
            try store.record(ProcessPoint(sampledAt: sampledAt, process: sample), for: identity)
            processHistory[identity] = try store.history(identity, now: .now)
        }
    }

    package func stopTracking(_ identity: TrackedProcess) {
        guard let store else { return }
        withStorage {
            try store.stopTracking(identity)
            tracked.removeAll { $0 == identity }
            ended.remove(identity)
            processHistory.removeValue(forKey: identity)
        }
    }

    package func fileDescriptors(_ process: ProcessSample, on host: Host) async throws -> Int? {
        try await MacCollector().fileDescriptors(host, process: process)
    }
}

extension Fleet {
    private func refreshHost(_ host: Host, preloaded: HostSample? = nil) async {
        guard refreshingHosts.insert(host).inserted else { return }
        defer { refreshingHosts.remove(host) }
        do {
            let sample = try await resolveSample(for: host, preloaded: preloaded)
            try acceptHostSample(sample, for: host)
        } catch is CancellationError {
            return
        } catch {
            recordHostFailure(error, for: host)
        }
    }

    private func resolveSample(for host: Host, preloaded: HostSample?) async throws -> HostSample {
        if let preloaded { return preloaded }
        return try await FleetSources.sample(host)
    }

    private func acceptHostSample(_ sample: HostSample, for host: Host) throws {
        var status = statuses[host, default: HostStatus()]
        let receivedAt = Date.now
        let previous = status.error == nil ? status.sample : nil
        let accepted = try status.accept(sample, receivedAt: receivedAt)
        statuses[host] = status
        guard accepted else { return }
        findingTrackers[host, default: FindingTracker()].accept(sample, now: receivedAt)
        let point = sample.historyPoint
        let diagnostic = DiagnosticPoint(sample: sample, previous: previous)
        appendRecent(point, for: host)
        if inspected == host {
            append(point, to: &histories[host, default: []], at: \.sampledAt, duration: 86_400)
            append(
                diagnostic, to: &diagnosticHistories[host, default: []], at: \.sampledAt,
                duration: 86_400)
        }
        guard let store else { return }
        withStorage { try store.record(point, diagnostics: diagnostic, for: host) }
    }

    private func recordHostFailure(_ error: any Error, for host: Host) {
        statuses[host, default: HostStatus()].fail(collectionError(error, on: host))
        findingTrackers[host, default: FindingTracker()].fail()
        let now = Date.now
        let diagnostic = DiagnosticPoint(gapAt: now)
        if inspected == host {
            append(
                diagnostic, to: &diagnosticHistories[host, default: []], at: \.sampledAt,
                duration: 86_400)
        }
        if let store { withStorage { try store.record(diagnostic, for: host) } }
        let gap = HistoryPoint(
            sampledAt: now, cpu: nil, memory: nil, disk: nil, receive: nil, send: nil)
        appendRecent(gap, for: host)
        if !host.usesPrometheus, let store {
            withStorage {
                try store.record(gap, for: host)
                if inspected == host {
                    append(
                        gap, to: &histories[host, default: []], at: \.sampledAt,
                        duration: 86_400)
                }
            }
        }
    }

    private func backfillIfNeeded(_ host: Host) async {
        guard host.usesPrometheus, let store,
            Date.now.timeIntervalSince(lastBackfill[host] ?? .distantPast) > 3_600,
            refreshingHistory.insert(host).inserted
        else { return }
        defer { refreshingHistory.remove(host) }
        do {
            let remote = try await PrometheusCollector().history(host)
            withStorage {
                let local = try store.history(host, now: .now)
                // Keep local readings and fill gaps with coarser query_range points.
                var localIndex = 0
                for point in remote {
                    while localIndex < local.count,
                        local[localIndex].sampledAt < point.sampledAt.addingTimeInterval(-35)
                    {
                        localIndex += 1
                    }
                    if localIndex == local.count
                        || local[localIndex].sampledAt > point.sampledAt.addingTimeInterval(35)
                    {
                        try store.record(point, for: host)
                    }
                }
                lastBackfill[host] = .now
                if inspected == host { try loadHistory(host, store: store) }
                backfillErrors.removeValue(forKey: host)
            }
        } catch is CancellationError {
            return
        } catch {
            backfillErrors[host] = "Prometheus history: \(error.localizedDescription)"
        }
    }

    private func restoreHistory(for host: Host) {
        guard let store else { return }
        withStorage {
            try loadHistory(host, store: store)
            diagnosticHistories[host] = try store.diagnostics(host, now: .now)
            for process in tracked where process.host == host {
                processHistory[process] = try store.history(process, now: .now)
            }
        }
    }

    private func loadHistory(_ host: Host, store: HistoryStore) throws {
        histories[host] = try store.history(host, now: .now)
    }

    private func appendRecent(_ point: HistoryPoint, for host: Host) {
        append(point, to: &recentHistory[host, default: []], at: \.sampledAt, duration: 900)
    }

    private func append<T>(
        _ point: T, to points: inout [T], at timestamp: KeyPath<T, Date>, duration: TimeInterval
    ) {
        points.append(point)
        // A Prometheus scrape can have occurred before a just-recorded client failure.
        if points.count > 1,
            points[points.count - 2][keyPath: timestamp] > point[keyPath: timestamp]
        {
            points.sort { $0[keyPath: timestamp] < $1[keyPath: timestamp] }
        }
        let cutoff = Date.now.addingTimeInterval(-duration)
        if let first = points.firstIndex(where: { $0[keyPath: timestamp] >= cutoff }) {
            points.removeFirst(first)
        } else {
            points.removeAll(keepingCapacity: true)
        }
    }

    private func refreshDetails(_ host: Host) async {
        guard refreshingDetails.insert(host).inserted else { return }
        let full = activityHost == host
        defer {
            refreshingDetails.remove(host)
            if !full && activityHost == host {
                Task { await refreshDetails(host) }
            }
        }
        do {
            if host.usesPrometheus {
                guard full else { return }
                workloads[host] = try await PrometheusCollector().workloads(host)
                activitySampledAt[host] = .now
            } else {
                let active = tracked.filter { $0.host == host && !ended.contains($0) }
                guard full || !active.isEmpty else { return }
                let samples = try await FleetSources.processes(
                    host, pids: full ? [] : active.map(\.pid))
                if full {
                    processes[host] = samples
                    activitySampledAt[host] = .now
                }
                record(samples, for: active)
            }
            inspectorErrors.removeValue(forKey: host)
        } catch is CancellationError {
            return
        } catch {
            inspectorErrors[host] = collectionError(error, on: host)
        }
    }

    private func record(_ samples: [ProcessSample], for identities: [TrackedProcess]) {
        guard let store else { return }
        let now = Date.now
        withStorage {
            for identity in identities where tracked.contains(identity) {
                if let sample = samples.first(where: {
                    $0.pid == identity.pid && $0.startedAt == identity.startedAt
                }) {
                    try store.record(ProcessPoint(sampledAt: now, process: sample), for: identity)
                } else if !samples.contains(where: { $0.pid == identity.pid && $0.startedAt == nil }
                ) {
                    ended.insert(identity)
                }
                if inspected == identity.host {
                    processHistory[identity] = try store.history(identity, now: now)
                }
            }
        }
    }

    private func withStorage(_ action: () throws -> Void) {
        do {
            try action()
        } catch {
            historyError = error.localizedDescription
        }
    }

    private func collectionError(_ error: any Error, on host: Host) -> String {
        if host == .windows { return "Windows via Karpathy: \(error.localizedDescription)" }
        return error.localizedDescription
    }
}
