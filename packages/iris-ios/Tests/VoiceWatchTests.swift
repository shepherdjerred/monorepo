import Foundation
import Testing

struct VoiceWatchTests {
    @Test func anEditedRequestGetsANewIdentityButARetryDoesNot() {
        var draft = IrisVoiceDraft()
        #expect(!draft.canSend)
        draft.text = "Did the scheduled job finish?"
        #expect(draft.canSend)
        let confirmed = draft.submission()
        #expect(draft.submission() == confirmed)
        draft.text = "Did the nightly backup finish?"
        #expect(draft.submission().id != confirmed.id)
        let steering = draft.submission(streamID: "run-fixture")
        #expect(draft.submission(streamID: "run-fixture") == steering)
        #expect(draft.submission(destination: "new").id != steering.id)
    }

    @Test func restoringAnUnsentDraftRetainsItsRequestIdentity() throws {
        var draft = IrisVoiceDraft()
        draft.text = "Summarize the latest run."
        let submission = draft.submission()
        var restored = try JSONDecoder().decode(
            IrisVoiceDraft.self, from: JSONEncoder().encode(draft))
        #expect(restored.submission() == submission)
    }

    @Test func watchReplyCarriesTheExactResultAndItsTimestamp() throws {
        let answer = IrisRequestStatus(
            sessionId: "topic-fixture", status: .done, answer: "Backups completed.",
            updatedAt: "2026-12-30T01:02:03.456Z", approvalRef: nil)
        let reply = IrisWatchReply.status(answer)
        let id = UUID()
        let frame = IrisWatchReplyFrame(correlationID: id, reply: reply)
        let decoded = try JSONDecoder().decode(
            IrisWatchReplyFrame.self, from: JSONEncoder().encode(frame))
        #expect(decoded.correlationID == id)
        #expect(decoded.reply == reply)
        #expect(answer.date != nil)
    }
}
