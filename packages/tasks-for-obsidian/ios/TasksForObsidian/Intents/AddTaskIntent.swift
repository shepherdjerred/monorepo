import AppIntents
import Foundation
import TaskNotesKit

@available(iOS 16.0, *)
struct AddTaskIntent: AppIntent {
    static let title: LocalizedStringResource = "Add a Task"
    static let description: IntentDescription = "Quickly add a new task in Facet"
    static let openAppWhenRun: Bool = false

    @Parameter(title: "Task Title")
    var taskTitle: String?

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let rawTitle: String
        if let provided = taskTitle,
            !provided.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        {
            rawTitle = provided
        } else {
            rawTitle = try await $taskTitle.requestValue("What task would you like to add?")
        }

        guard
            let group = FileManager.default.containerURL(
                forSecurityApplicationGroupIdentifier: "group.com.tasksforobsidian"
            )
        else {
            throw AddTaskIntentError.unavailableContainer
        }
        let queue = try FacetIntentQueue(
            directory: group.appendingPathComponent("FacetIntentActions", isDirectory: true)
        )
        let capture = try queue.enqueue(title: rawTitle)
        return .result(dialog: "Added \"\(capture.title)\" to Facet.")
    }
}

private enum AddTaskIntentError: Error {
    case unavailableContainer
}
