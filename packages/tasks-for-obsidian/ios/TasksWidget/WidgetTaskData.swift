import Foundation
import OSLog
import TaskNotesKit

internal enum FacetWidgetAppGroup {
    static let identifier = "group.com.tasksforobsidian"
    private static let logger = Logger(subsystem: "red.sjer.facet", category: "Widget")

    static var containerURL: URL? {
        FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: identifier
        )
    }

    static func loadEnvelope() -> FacetWidgetEnvelope? {
        guard let group = containerURL else {
            return nil
        }
        do {
            guard let data = try FacetWidgetSnapshotStore(directory: group).read() else {
                return nil
            }
            let envelope = try JSONDecoder().decode(FacetWidgetEnvelope.self, from: data)
            guard envelope.schemaVersion == 2 else { throw WidgetSnapshotError.invalidEnvelope }
            return envelope
        } catch {
            logger.error("The widget snapshot could not be read. Open Facet to refresh it.")
            return nil
        }
    }

    static func saveEnvelope(_ envelope: FacetWidgetEnvelope) {
        guard let group = containerURL else { return }
        do {
            let encoded = try JSONEncoder().encode(envelope)
            try FacetWidgetSnapshotStore(directory: group).write(encoded)
        } catch {
            logger.error("The widget snapshot could not be updated.")
        }
    }
}

extension FacetWidgetDay {
    static var empty: FacetWidgetDay {
        FacetWidgetDay(
            todayTasks: [],
            stats: FacetWidgetStats(total: 0, overdue: 0, today: 0)
        )
    }

    static var placeholder: FacetWidgetDay {
        FacetWidgetDay(
            todayTasks: [
                FacetWidgetTask(
                    id: "1",
                    title: "Review pull request",
                    priority: "P2",
                    completed: false,
                    due: nil,
                    dateLabel: "Today",
                    project: "Work"
                ),
                FacetWidgetTask(
                    id: "2",
                    title: "Buy groceries",
                    priority: "P3",
                    completed: false,
                    due: nil,
                    dateLabel: "Today",
                    project: "Personal"
                ),
                FacetWidgetTask(
                    id: "3",
                    title: "Schedule dentist appointment",
                    priority: "P1",
                    completed: true,
                    due: nil,
                    dateLabel: nil,
                    project: nil
                ),
            ],
            stats: FacetWidgetStats(total: 12, overdue: 1, today: 3)
        )
    }
}

private enum WidgetSnapshotError: Error {
    case invalidEnvelope
}

extension Calendar {
    static var gregorianLocal: Calendar {
        var value = Calendar(identifier: .gregorian)
        value.timeZone = .current
        return value
    }
}
