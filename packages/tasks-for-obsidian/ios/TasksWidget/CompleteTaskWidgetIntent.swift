import AppIntents
import Foundation
import TaskNotesKit
import WidgetKit

/// Interactive widget intent that queues a task completion in the App Group without opening
/// SQLite from the widget extension, then optimistically refreshes the widget snapshot.
@available(iOS 17.0, *)
struct CompleteTaskWidgetIntent: AppIntent {
    static let title: LocalizedStringResource = "Complete Task"
    static let description: IntentDescription = "Marks a task complete from the Facet widget."
    static let openAppWhenRun: Bool = false

    @Parameter(title: "Task ID")
    var taskId: String

    init() {
        self.taskId = ""
    }

    init(taskId: String) {
        self.taskId = taskId
    }

    func perform() async throws -> some IntentResult {
        let trimmed = taskId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let group = FacetWidgetAppGroup.containerURL else {
            return .result()
        }
        let queue = try FacetIntentQueue(
            directory: group.appendingPathComponent("FacetIntentActions", isDirectory: true)
        )
        _ = try queue.enqueueCompletion(taskId: trimmed)

        if let current = FacetWidgetAppGroup.loadEnvelope() {
            let optimistic = current.completing(taskId: trimmed)
            FacetWidgetAppGroup.saveEnvelope(optimistic)
        }
        WidgetCenter.shared.reloadTimelines(ofKind: "TodayTasksWidget")
        return .result()
    }
}
