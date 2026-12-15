import Foundation
import TaskNotesKit
import Testing

@Suite("Facet Studio Moss Tokens, 5-Tier Due Dates & Feedback Policy")
struct FacetDesignTokensAndDueTierTests {
    @Test("Studio Moss tokens expose expected brand, priority tint, and 13 swatches")
    func studioMossTokens() {
        #expect(FacetDesignTokens.schemaVersion == 2)
        #expect(FacetDesignTokens.brandName == "Studio Moss")
        #expect(FacetDesignTokens.light.brand.hex == "#4A6B2A")
        #expect(FacetDesignTokens.dark.brand.hex == "#9ED666")
        #expect(FacetDesignTokens.light.brandAction.hex == "#4F722D")
        #expect(FacetDesignTokens.priorityTintOpacity == 0.1)
        #expect(FacetDesignTokens.swatches.count == 13)
        #expect(FacetDesignTokens.swatch(named: "moss")?.color.hex == "#4a6b2a")
    }

    @Test("5-tier due date classifier separates Overdue, Today, Tomorrow, Next 2-7 days, and Later")
    func fiveTierDueDateClassification() throws {
        let fixedNow = try #require(ViewerCalendar.parseISO8601("2026-06-15T10:00:00Z"))
        let calendar = ViewerCalendar(today: "2026-06-15", timeZone: .gmt, instant: fixedNow)

        #expect(
            FacetDueDateTier.classify(dueCivil: "2026-06-14", calendar: calendar, completed: false)
                == .overdue
        )
        #expect(
            FacetDueDateTier.classify(dueCivil: "2026-06-14", calendar: calendar, completed: true)
                == .later
        )
        #expect(FacetDueDateTier.classify(dueCivil: "2026-06-15", calendar: calendar) == .today)
        #expect(FacetDueDateTier.classify(dueCivil: "2026-06-16", calendar: calendar) == .tomorrow)
        #expect(FacetDueDateTier.classify(dueCivil: "2026-06-17", calendar: calendar) == .thisWeek)
        #expect(FacetDueDateTier.classify(dueCivil: "2026-06-22", calendar: calendar) == .thisWeek)
        #expect(FacetDueDateTier.classify(dueCivil: "2026-06-23", calendar: calendar) == .later)

        #expect(FacetDueDateTier.overdue.color(in: FacetDesignTokens.light).hex == "#D1453B")
        #expect(FacetDueDateTier.today.color(in: FacetDesignTokens.light).hex == "#15803D")
        #expect(FacetDueDateTier.tomorrow.color(in: FacetDesignTokens.light).hex == "#AD6200")
        #expect(FacetDueDateTier.thisWeek.color(in: FacetDesignTokens.light).hex == "#692EC2")
        #expect(FacetDueDateTier.later.color(in: FacetDesignTokens.light).hex == "#66625D")
    }

    @Test("Bundled presentation tokens and feedback policy match Wave 3 contract")
    func bundledTokensAndFeedbackPolicy() {
        let tokens = FacetPresentationTokens.shared
        #expect(tokens.mobile.checkboxSize == 22)
        #expect(tokens.mobile.detailDetents == [0.75, 1])
        #expect(tokens.desktop.sidebar.min == 180)
        #expect(tokens.desktop.sidebar.ideal == 220)
        #expect(tokens.desktop.sidebar.max == 320)
        #expect(tokens.motion.milliseconds.hover == 120)
        #expect(tokens.motion.milliseconds.toastEnter == 180)
        #expect(tokens.motion.milliseconds.toastExit == 140)

        let policy = FacetFeedbackPolicy.shared
        #expect(policy.defaults.sounds)
        #expect(policy.defaults.mobileHaptics)
        #expect(policy.defaults.desktopHaptics)
        #expect(policy.events["created"]?.sound == "create")
        #expect(policy.events["created"]?.haptic == "success")
        #expect(policy.events["completed"]?.sound == "complete")
        #expect(policy.events["completed"]?.haptic == "success")
        #expect(policy.events["deleted"]?.sound == "delete")
        #expect(policy.events["deleted"]?.haptic == "light")
        #expect(policy.events["reopened"]?.sound == "reverse")
        #expect(policy.events["reopened"]?.haptic == "light")
        #expect(policy.events["undone"]?.sound == "reverse")
        #expect(policy.events["undone"]?.haptic == "light")
        #expect(policy.events["saved"]?.sound == nil)
        #expect(policy.events["saved"]?.haptic == "none")
    }
}
