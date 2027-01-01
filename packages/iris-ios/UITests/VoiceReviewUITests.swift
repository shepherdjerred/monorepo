import XCTest

@MainActor
final class VoiceReviewUITests: XCTestCase {
    func testVoiceDraftCanBeEditedOrCancelledBeforeSending() {
        let app = XCUIApplication()
        app.launchArguments = ["--iris-fixture", "--iris-fixture-voice"]
        app.launch()

        let draft = app.descendants(matching: .any)["irisVoiceDraftText"].firstMatch
        XCTAssertTrue(draft.waitForExistence(timeout: 10))
        XCTAssertEqual(draft.value as? String, "Check whether the nightly backups finished.")
        draft.tap()
        draft.typeText(" Confirm the latest run.")
        XCTAssertTrue((draft.value as? String)?.contains("Confirm the latest run.") == true)
        XCTAssertTrue(app.buttons["Send"].isEnabled)

        app.buttons["Cancel"].tap()
        XCTAssertTrue(app.buttons["Send sample"].waitForExistence(timeout: 5))
        XCTAssertFalse(draft.exists)
    }
}
