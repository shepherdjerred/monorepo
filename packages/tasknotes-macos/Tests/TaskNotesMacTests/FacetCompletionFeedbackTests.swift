import Foundation
import SwiftUI
import Synchronization
import TaskNotesKit
import Testing

@testable import TaskNotesFacetUI

private final class MockVoiceTracker: Sendable {
    struct Snapshot: Sendable {
        var playCount: Int = 0
        var prepareCount: Int = 0
        var stopCount: Int = 0
        var restartCount: Int = 0
    }

    private let state = Mutex(Snapshot())

    nonisolated func recordPrepare() {
        state.withLock { $0.prepareCount += 1 }
    }

    nonisolated func recordPlay(restarted: Bool) {
        state.withLock {
            $0.playCount += 1
            if restarted {
                $0.restartCount += 1
            }
        }
    }

    nonisolated func recordStop() {
        state.withLock { $0.stopCount += 1 }
    }

    nonisolated func snapshot() -> Snapshot {
        state.withLock { $0 }
    }
}

nonisolated private final class MockAudioVoice: FacetAudioVoice {
    private let tracker: MockVoiceTracker
    var isPlaying: Bool = false
    var currentTime: TimeInterval = 0

    init(tracker: MockVoiceTracker) {
        self.tracker = tracker
    }

    @discardableResult
    func prepareToPlay() -> Bool {
        tracker.recordPrepare()
        return true
    }

    @discardableResult
    func play() -> Bool {
        let wasPlaying = isPlaying
        isPlaying = true
        tracker.recordPlay(restarted: wasPlaying)
        return true
    }

    func stop() {
        isPlaying = false
        tracker.recordStop()
    }
}

@MainActor
struct FacetCompletionFeedbackTests {
    @Test("All four feedback cues and haptic kinds map directly from feedback.json")
    func feedbackEventMapping() {
        #expect(FacetFeedbackEvent.created.cueName == "create")
        #expect(FacetFeedbackEvent.completed.cueName == "complete")
        #expect(FacetFeedbackEvent.deleted.cueName == "delete")
        #expect(FacetFeedbackEvent.reopened.cueName == "reverse")
        #expect(FacetFeedbackEvent.undone.cueName == "reverse")
        #expect(FacetFeedbackEvent.saved.cueName == nil)

        #expect(FacetFeedbackEvent.created.hapticKind == .success)
        #expect(FacetFeedbackEvent.completed.hapticKind == .success)
        #expect(FacetFeedbackEvent.deleted.hapticKind == .light)
        #expect(FacetFeedbackEvent.reopened.hapticKind == .light)
        #expect(FacetFeedbackEvent.undone.hapticKind == .light)
        #expect(FacetFeedbackEvent.saved.hapticKind == .none)
    }

    @Test("FacetNativeStyle resolves Studio Moss brand, swatches, and 5-tier due colors")
    func studioMossNativeStyle() throws {
        var lightEnv = EnvironmentValues()
        lightEnv.colorScheme = .light
        var darkEnv = EnvironmentValues()
        darkEnv.colorScheme = .dark

        let lightBrand = FacetNativeStyle.brand.resolve(in: lightEnv)
        let darkBrand = FacetNativeStyle.brand.resolve(in: darkEnv)
        #expect(abs(Double(lightBrand.red) - FacetDesignTokens.light.brand.red) < 0.02)
        #expect(abs(Double(lightBrand.green) - FacetDesignTokens.light.brand.green) < 0.02)
        #expect(abs(Double(darkBrand.green) - FacetDesignTokens.dark.brand.green) < 0.02)

        #expect(FacetNativeStyle.colorSwatches.count == 13)
        #expect(FacetNativeStyle.colorSwatches.contains { $0.name == "moss" })

        let fixedNow = try #require(ViewerCalendar.parseISO8601("2026-06-15T10:00:00Z"))
        let calendar = ViewerCalendar(today: "2026-06-15", timeZone: .gmt, instant: fixedNow)
        let overdueResolved = FacetNativeStyle.dueDateColor(for: "2026-06-14", calendar: calendar)
            .resolve(in: lightEnv)
        let thisWeekResolved = FacetNativeStyle.dueDateColor(for: "2026-06-19", calendar: calendar)
            .resolve(in: lightEnv)
        #expect(
            abs(Double(overdueResolved.red) - FacetDesignTokens.light.dueDate.overdue.red) < 0.02
        )
        #expect(
            abs(Double(thisWeekResolved.blue) - FacetDesignTokens.light.dueDate.thisWeek.blue)
                < 0.02
        )
    }

    @Test("Polyphonic audio player preloads all 4 cues and never drops rapid burst chimes")
    func polyphonicBurstPlaybackAndSceneGate() async throws {
        let tracker = MockVoiceTracker()
        let player = FacetNativeAudioPlayer(maxVoicesPerCue: 3) { _ in
            MockAudioVoice(tracker: tracker)
        }
        let permission = FacetAudioPermission()
        let generation = permission.generation
        let dummyURL = URL(fileURLWithPath: "/tmp/cue.wav")
        let urls = [
            "create": dummyURL,
            "complete": dummyURL,
            "delete": dummyURL,
            "reverse": dummyURL,
        ]

        try await player.preload(urls, generation: generation, permission: permission)
        #expect(await player.preloadedCueNames() == Set(urls.keys))
        #expect(tracker.snapshot().prepareCount == 4)

        let sceneID = UUID()
        let activation = UUID()
        permission.setScene(sceneID, activation: activation)
        let owner = FacetAudioPermission.Owner(id: sceneID, activation: activation)

        // Rapid burst of 5 consecutive completions while previous voices are still playing:
        // first 3 allocate distinct voices (up to maxVoicesPerCue = 3), 4th and 5th restart pooled voices.
        for _ in 0..<5 {
            let played = try await player.play(
                "complete",
                url: dummyURL,
                generation: generation,
                permission: permission,
                owner: owner
            )
            #expect(played)
        }
        #expect(await player.voiceCount(for: "complete") == 3)
        let burstStats = tracker.snapshot()
        #expect(burstStats.playCount == 5)
        #expect(burstStats.restartCount == 2)

        // Backgrounding the scene immediately blocks further playback.
        permission.setScene(sceneID, activation: nil)
        let blocked = try await player.play(
            "complete",
            url: dummyURL,
            generation: generation,
            permission: permission,
            owner: owner
        )
        #expect(!blocked)
    }

    @Test(
        "Feedback controller dispatches differentiated haptics and respects desktopHaptics default"
    )
    func differentiatedHapticsAndSceneBackgrounding() async throws {
        let suiteName = "red.sjer.facet.feedback.test.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        let tracker = MockVoiceTracker()
        let mockPlayer = FacetNativeAudioPlayer(maxVoicesPerCue: 3) { _ in
            MockAudioVoice(tracker: tracker)
        }
        var firedHaptics: [FacetHapticKind] = []
        let controller = FacetFeedbackController(
            defaults: defaults,
            enabledForLaunch: true,
            audioPlayer: mockPlayer,
            hapticSink: { firedHaptics.append($0) }
        )

        #expect(controller.soundsEnabled)
        #expect(controller.hapticsEnabled)
        #expect(controller.soundURLs.count == 4)

        let sceneID = UUID()
        controller.setSceneActive(true, sceneID: sceneID)

        controller.trigger(.completed)
        controller.trigger(.created)
        controller.trigger(.deleted)
        controller.trigger(.reopened)
        controller.trigger(.undone)
        controller.trigger(.saved)
        controller.triggerSelection()
        controller.triggerError()

        // Wait deterministically for the MainActor sensory delivery tasks to finish.
        for _ in 0..<200 where tracker.snapshot().playCount < 5 {
            try await _Concurrency.Task.sleep(for: .milliseconds(10))
        }

        #expect(firedHaptics.contains(.success))
        #expect(firedHaptics.contains(.light))
        #expect(firedHaptics.contains(.selection))
        #expect(firedHaptics.contains(.error))
        #expect(firedHaptics.count(where: { $0 == .success }) == 2)
        #expect(firedHaptics.count(where: { $0 == .light }) == 3)
        #expect(tracker.snapshot().playCount == 5)

        // Backgrounded scene suppresses both haptics and audio.
        let countBeforeBackground = firedHaptics.count
        let playsBeforeBackground = tracker.snapshot().playCount
        controller.setSceneActive(false, sceneID: sceneID)
        controller.trigger(.completed)
        controller.triggerSelection()
        try await _Concurrency.Task.sleep(for: .milliseconds(40))
        #expect(firedHaptics.count == countBeforeBackground)
        #expect(tracker.snapshot().playCount == playsBeforeBackground)
    }

    @Test("Undo toast pauses countdown while hovered or while VoiceOver is running")
    func undoToastHoverAndVoiceOverPause() async throws {
        let local = FacetLocalStore(database: try FacetSQLiteDatabase(inMemoryNamed: ":memory:"))
        let store = FacetStore(localStore: local, tokenStore: InMemoryTokenStore())
        store.undoToastDuration = .milliseconds(50)

        store.presentUndoToast("Completed \"Milk\"")
        #expect(store.undoToastMessage == "Completed \"Milk\"")

        // Hover pauses countdown indefinitely and cancels the pending dismiss task.
        store.setUndoToastHovered(true)
        #expect(store.isUndoToastCountdownPaused)
        #expect(store.undoDismissTask == nil)
        try await _Concurrency.Task.sleep(for: .milliseconds(90))
        #expect(store.undoToastMessage == "Completed \"Milk\"")

        // Unhover resumes remaining countdown and dismisses cleanly.
        store.setUndoToastHovered(false)
        #expect(!store.isUndoToastCountdownPaused)
        let hoverResumeTask = try #require(store.undoDismissTask)
        await hoverResumeTask.value
        #expect(store.undoToastMessage == nil)

        // VoiceOver active pauses countdown until turned off.
        store.setUndoToastVoiceOverRunning(true)
        store.presentUndoToast("Deleted \"Old note\"")
        #expect(store.isUndoToastCountdownPaused)
        #expect(store.undoDismissTask == nil)
        try await _Concurrency.Task.sleep(for: .milliseconds(90))
        #expect(store.undoToastMessage == "Deleted \"Old note\"")

        store.setUndoToastVoiceOverRunning(false)
        #expect(!store.isUndoToastCountdownPaused)
        let voiceOverResumeTask = try #require(store.undoDismissTask)
        await voiceOverResumeTask.value
        #expect(store.undoToastMessage == nil)
    }

    @Test(
        "Rapid completions are durable immediately, keep independent checkmarks, and Undo the named task"
    )
    func rapidCompletion() throws {
        let local = FacetLocalStore(database: try FacetSQLiteDatabase(inMemoryNamed: ":memory:"))
        let store = FacetStore(localStore: local, tokenStore: InMemoryTokenStore())
        let first = try #require(store.createQuickTask(rawInput: "Buy milk"))
        let second = try #require(store.createQuickTask(rawInput: "Return books"))
        store.toggleTaskCompletion(first)
        let firstReceipt = try #require(store.completionRow(for: first.id)?.receipt)
        store.toggleTaskCompletion(second)
        let secondReceipt = try #require(store.completionRow(for: second.id)?.receipt)
        #expect(firstReceipt != secondReceipt)
        #expect(store.todayCount == 0)
        #expect(store.openListPresentationTasks.map(\.id) == [first.id, second.id])
        store.undoAction(for: firstReceipt)
        #expect(store.completedTasks.count == 2)
        store.undoAction(for: secondReceipt)
        #expect(store.todayCount == 1)
        #expect(store.completionRow(for: second.id) == nil)
        #expect(store.completionRow(for: first.id)?.receipt == firstReceipt)
        store.destination = .section(.completed)
        #expect(store.completedTasks(from: store.listPresentationTasks).map(\.id) == [first.id])
    }

    @Test("Completion focus keeps the same action on an adjacent task or the list heading")
    func focusAfterCompletion() {
        let tasks = ["a", "b", "c"]
        #expect(
            FacetTaskFocusTarget.completion("a").afterRemovingRows(
                from: tasks, remaining: ["b", "c"]) == .completion("b"))
        #expect(
            FacetTaskFocusTarget.title("c").afterRemovingRows(from: tasks, remaining: ["a", "b"])
                == .title("b"))
        #expect(
            FacetTaskFocusTarget.completion("b").afterRemovingRows(from: tasks, remaining: [])
                == .heading)
    }

    @Test("Haptics acknowledge the second quick tap even when its sound is suppressed")
    func hapticWithBusyAudio() async {
        var calls: [String] = []
        await FacetSensoryDelivery.deliver(
            soundEnabled: true,
            audio: {
                calls.append("audio")
                return false
            },
            current: { true },
            haptic: { calls.append("haptic") })
        #expect(calls == ["haptic", "audio"])
    }
}
