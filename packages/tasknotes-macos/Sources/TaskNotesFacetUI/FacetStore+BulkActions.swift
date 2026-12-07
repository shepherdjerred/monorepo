import Foundation
public import TaskNotesKit

extension FacetStore {
    /// Reorders a dragged task before a target task inside a list/group using `child_order`.
    public func reorderTask(
        draggedId: String,
        beforeTargetId targetId: String,
        inGroup tasks: [Task]
    ) {
        let resolvedDragged = localStore.resolvedID(draggedId)
        let resolvedTarget = localStore.resolvedID(targetId)
        guard resolvedDragged != resolvedTarget,
            let fromIndex = tasks.firstIndex(where: { $0.id == resolvedDragged }),
            let toIndex = tasks.firstIndex(where: { $0.id == resolvedTarget })
        else { return }

        var reordered = tasks
        let moved = reordered.remove(at: fromIndex)
        let insertIndex = fromIndex < toIndex ? toIndex : toIndex
        reordered.insert(moved, at: min(insertIndex, reordered.count))

        let moves = reordered.enumerated().compactMap { index, task -> TaskMoveEntry? in
            let order = Double(index + 1)
            guard order != task.child_order else { return nil }
            return TaskMoveEntry(
                id: task.id,
                project_id: task.project_id,
                section_id: task.section_id,
                parent_id: task.parent_id,
                child_order: order
            )
        }
        guard !moves.isEmpty else { return }
        localStore.moveTasks(moves)
        presentUndoToast("Reordered tasks")
        scheduleAutoSync()
    }

    public func bulkCompleteTasks(_ ids: Set<String>) {
        let targets = ids.compactMap { task(for: $0) }.filter { !$0.completed && !$0.is_deleted }
        guard !targets.isEmpty else { return }
        for target in targets {
            localStore.completeTask(id: target.id, at: calendar.instant)
        }
        feedback.trigger(.completed)
        presentUndoToast(
            targets.count == 1 ? "Completed 1 task" : "Completed \(targets.count) tasks"
        )
        scheduleAutoSync()
    }

    public func bulkDeleteTasks(_ ids: Set<String>) {
        let targets = ids.compactMap { task(for: $0) }.filter { !$0.is_deleted }
        guard !targets.isEmpty else { return }
        for target in targets {
            if selectedTaskId == target.id {
                selectedTaskId = nil
                showsInspector = false
            }
            localStore.deleteTask(id: target.id)
        }
        feedback.trigger(.deleted)
        presentUndoToast(
            targets.count == 1 ? "Deleted 1 task" : "Deleted \(targets.count) tasks"
        )
        scheduleAutoSync()
    }

    public func bulkSetPriority(_ ids: Set<String>, priority: Priority) {
        let targets = ids.compactMap { task(for: $0) }.filter { !$0.is_deleted }
        guard !targets.isEmpty else { return }
        for target in targets {
            localStore.updateTask(id: target.id, patch: FacetTaskPatch(priority: priority))
        }
        presentUndoToast(
            "Updated priority for \(targets.count) \(targets.count == 1 ? "task" : "tasks")"
        )
        scheduleAutoSync()
    }
}
