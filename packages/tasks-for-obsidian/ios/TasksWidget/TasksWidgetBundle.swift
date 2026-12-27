import SwiftUI
import TaskNotesKit
import WidgetKit

@main
struct TasksWidgetBundle: WidgetBundle {
    init() {
        TaskNotesErrorReporting.start(component: "ios-widget")
    }

    var body: some Widget {
        TodayTasksWidget()
        if #available(iOS 18.0, *) {
            QuickAddTaskControl()
        }
    }
}
