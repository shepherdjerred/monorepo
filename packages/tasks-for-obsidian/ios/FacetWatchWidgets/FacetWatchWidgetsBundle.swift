import SwiftUI
import TaskNotesKit
import WidgetKit

@main
struct FacetWatchWidgetsBundle: WidgetBundle {
    init() {
        TaskNotesErrorReporting.start(component: "watch-widget")
    }

    var body: some Widget {
        FacetWatchComplication()
    }
}
