import Foundation
import TaskNotesKit
import Testing

@testable import TaskNotesFacetUI

@Suite("TaskNotesURL Deep-Link Normalization")
struct TaskNotesURLTests {
    @Test("Parses all canonical section, board, and browse routes")
    func parsesSectionsAndBoardRoutes() throws {
        let cases: [(String, FacetURLTarget)] = [
            ("tasknotes://inbox", .destination(.section(.inbox))),
            ("tasknotes://today", .destination(.section(.today))),
            ("tasknotes://upcoming", .destination(.section(.upcoming))),
            ("tasknotes://completed", .destination(.section(.completed))),
            ("tasknotes://browse", .action(.browse)),
            ("tasknotes://board", .destination(.board)),
            ("tasknotes://kanban", .destination(.board)),
            ("tasknotes://today/", .destination(.section(.today))),
        ]
        for (raw, expected) in cases {
            let url = try #require(URL(string: raw))
            let parsed = try #require(TaskNotesURL(url), "expected \(raw) to parse")
            #expect(parsed.target == expected, "route \(raw)")
        }
    }

    @Test("Parses singular and plural entity routes")
    func parsesSingularAndPluralEntityRoutes() throws {
        let cases: [(String, FacetURLTarget)] = [
            ("tasknotes://task/t-1", .task(id: "t-1")),
            ("tasknotes://tasks/t-1", .task(id: "t-1")),
            ("tasknotes://project/p-1", .destination(.project(id: "p-1"))),
            ("tasknotes://projects/p-1", .destination(.project(id: "p-1"))),
            ("tasknotes://label/l-1", .destination(.label(id: "l-1"))),
            ("tasknotes://labels/l-1", .destination(.label(id: "l-1"))),
            ("tasknotes://tag/l-1", .destination(.label(id: "l-1"))),
            ("tasknotes://tags/l-1", .destination(.label(id: "l-1"))),
            ("tasknotes://filter/f-1", .destination(.filter(id: "f-1"))),
            ("tasknotes://filters/f-1", .destination(.filter(id: "f-1"))),
            ("tasknotes://view/f-1", .destination(.filter(id: "f-1"))),
            ("tasknotes://saved-views/f-1", .destination(.filter(id: "f-1"))),
        ]
        for (raw, expected) in cases {
            let url = try #require(URL(string: raw))
            let parsed = try #require(TaskNotesURL(url), "expected \(raw) to parse")
            #expect(parsed.target == expected, "route \(raw)")
        }
    }

    @Test("Parses action routes and query parameters with round-trip encoding")
    func parsesActionRoutesAndQueryParameters() throws {
        let quickAddURL = try #require(URL(string: "tasknotes://quick-add?text=Pay%20rent%20p1"))
        let quickAdd = try #require(TaskNotesURL(quickAddURL))
        #expect(quickAdd.target == .action(.quickAdd))
        #expect(quickAdd.text == "Pay rent p1")
        #expect(quickAdd.query == nil)
        #expect(TaskNotesURL(quickAdd.url) == quickAdd)

        let searchURL = try #require(URL(string: "tasknotes://search?q=incident%20report"))
        let search = try #require(TaskNotesURL(searchURL))
        #expect(search.target == .action(.search))
        #expect(search.query == "incident report")
        #expect(search.text == nil)
        #expect(TaskNotesURL(search.url) == search)

        let settingsURL = try #require(URL(string: "tasknotes://settings"))
        let settings = try #require(TaskNotesURL(settingsURL))
        #expect(settings.target == .action(.settings))

        let queuedURL = try #require(URL(string: "tasknotes://queued-capture"))
        let queued = try #require(TaskNotesURL(queuedURL))
        #expect(queued.target == .action(.queuedCapture))
    }

    @Test("Rejects malformed schemes, traversal IDs, missing IDs, and extra path segments")
    func rejectsInvalidDeepLinks() throws {
        let invalidURLs = [
            "https://today",
            "tasknotes://unknown-route",
            "tasknotes://task",
            "tasknotes://tasks/",
            "tasknotes://project/..",
            "tasknotes://projects/a/b",
            "tasknotes://today/extra",
            "tasknotes://today/a/b",
        ]
        for raw in invalidURLs {
            let url = try #require(URL(string: raw))
            #expect(TaskNotesURL(url) == nil, "expected \(raw) to be rejected")
        }
    }

    @Test("FacetStore.handleURL applies browse, quick-add prefill, and search prefill")
    @MainActor
    func storeHandleURLUpdatesWorkspaceState() throws {
        let store = FacetStore(
            localStore: FacetLocalStore(),
            defaults: try #require(UserDefaults(suiteName: "urllinks.\(UUID().uuidString)")),
            isIsolatedLaunch: true
        )

        store.handleURL(try #require(URL(string: "tasknotes://projects/proj-9")))
        #expect(store.destination == .project(id: "proj-9"))

        store.handleURL(try #require(URL(string: "tasknotes://saved-views/flt-2")))
        #expect(store.destination == .filter(id: "flt-2"))

        store.handleURL(try #require(URL(string: "tasknotes://tasks/task-7")))
        #expect(store.selectedTaskId == "task-7")
        #expect(store.showsInspector)

        let browseBefore = store.browseFocusedRequest
        store.handleURL(try #require(URL(string: "tasknotes://browse")))
        #expect(store.browseFocusedRequest == browseBefore + 1)

        store.handleURL(try #require(URL(string: "tasknotes://quick-add?text=Buy%20milk")))
        #expect(store.showsCapture)
        #expect(store.pendingCaptureText == "Buy milk")

        let searchBefore = store.searchFocusedRequest
        store.handleURL(try #require(URL(string: "tasknotes://search?q=dentist")))
        #expect(store.searchFocusedRequest == searchBefore + 1)
        #expect(store.pendingSearchQuery == "dentist")

        store.handleURL(try #require(URL(string: "tasknotes://settings")))
        #expect(store.showsSettings)
    }
}
