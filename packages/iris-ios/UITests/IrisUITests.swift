import XCTest

@MainActor
final class IrisUITests: XCTestCase {
    func testBrowserAndBridge() {
        let app = XCUIApplication()
        app.launchArguments = ["--iris-fixture"]
        app.launch()
        let send = app.buttons["Send sample"]
        XCTAssertTrue(send.waitForExistence(timeout: 15))
        send.tap()
        XCTAssertTrue(app.buttons["Sent"].waitForExistence(timeout: 5))
    }

    func testOfflineRecovery() {
        let app = XCUIApplication()
        app.launchArguments = ["--iris-fixture-offline"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Can’t reach Iris"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Try again"].isEnabled)
    }

    func testShareIntoActiveChat() {
        let app = XCUIApplication()
        app.launchArguments = ["--iris-fixture-share"]
        app.launch()
        XCTAssertTrue(app.buttons["Steer now"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Trail guide.pdf"].exists)
    }
}
