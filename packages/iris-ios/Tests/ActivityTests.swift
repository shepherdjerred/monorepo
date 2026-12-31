import Foundation
import Testing

struct ActivityTests {
    @Test(arguments: ["home", "topic-sample"])
    func liveActivityLinksOpenSelectedChat(sessionID: String) throws {
        let attributes = IrisActivityAttributes(sessionId: sessionID, messageId: "msg-example")
        let link = try #require(attributes.destination)
        #expect(IrisActivityAttributes.destination(from: link) == sessionID)
        #expect(link.query == "sessionId=\(sessionID)")
    }

    @Test(arguments: [
        "https://run?sessionId=home",
        "red.sjer.iris://other?sessionId=home",
        "red.sjer.iris://run?sessionId=home&sessionId=topic-demo",
        "red.sjer.iris://run?sessionId=topic-a%2Fb",
        "red.sjer.iris://run?sessionId=topic-a#external",
    ])
    func liveActivityLinksRejectUnexpectedRoutes(raw: String) throws {
        let link = try #require(URL(string: raw))
        #expect(IrisActivityAttributes.destination(from: link) == nil)
    }

    @Test
    func activityDecodesDaemonStatusPayload() throws {
        let text = #"{"status":"needsYou","updatedAt":"2026-12-31T15:00:00.000Z"}"#
        let state = try JSONDecoder().decode(
            IrisActivityAttributes.ContentState.self, from: Data(text.utf8))
        #expect(state.status == .needsAttention)
        #expect(state.updatedAt == "2026-12-31T15:00:00.000Z")
    }
}
