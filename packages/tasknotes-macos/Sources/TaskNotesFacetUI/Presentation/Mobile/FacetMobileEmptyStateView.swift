import SwiftUI
import TaskNotesKit

/// Warm, minimal Studio Moss empty state view shared across Inbox, Today, Upcoming,
/// Projects, Search, and Completed views.
internal struct FacetEmptyStateView: View {
    let icon: String
    let title: String
    let message: String

    var body: some View {
        VStack(spacing: 12) {
            ZStack {
                Circle()
                    .fill(FacetNativeStyle.brandPill)
                    .frame(width: 56, height: 56)
                Image(systemName: icon)
                    .font(.title2.weight(.medium))
                    .foregroundStyle(FacetNativeStyle.brand)
            }
            .accessibilityHidden(true)

            VStack(spacing: 4) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(FacetNativeStyle.text)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                Text(message)
                    .font(.subheadline)
                    .foregroundStyle(FacetNativeStyle.textSecondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: 300)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 44)
        .padding(.horizontal, 20)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(AccessibilityIdentifier.TaskList.empty)
    }
}
