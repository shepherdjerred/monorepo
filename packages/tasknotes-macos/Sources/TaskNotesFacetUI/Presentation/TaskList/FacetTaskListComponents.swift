import Foundation
import SwiftUI
import TaskNotesKit

internal struct FacetFlatListSpec {
    let heading: String
    let subtitle: String
    let tasks: [Task]
    let showProjectBadge: Bool
    var allowInlineCompose: Bool = true
    var emptyIcon: String = "checkmark.seal.fill"
    let emptyTitle: String
    let emptyMessage: String
}

internal struct FacetGroupedListSpec {
    let heading: String?
    let subtitle: String?
    let groups: [FacetTaskGroup]
    let showProjectBadge: Bool
    let showWeekStrip: Bool
    let projectIdForSections: String?
    var allowInlineCompose: Bool = true
    var emptyIcon: String = "checkmark.seal.fill"
    let emptyTitle: String
    let emptyMessage: String
}

internal struct FacetSyncStatusBanners: View {
    let store: FacetStore
    var onOpenSettings: (() -> Void)?

    var body: some View {
        VStack(spacing: 0) {
            if let warning = store.persistenceWarning {
                HStack(spacing: 10) {
                    Image(systemName: "externaldrive.badge.exclamationmark")
                        .foregroundStyle(.orange)
                    Text(warning)
                        .font(.caption)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    if store.canRecoverCorruptedDatabase {
                        Button("Reset & Resync") {
                            _Concurrency.Task { await store.recoverFromCorruptedDatabase() }
                        }
                        .controlSize(.small)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(.orange.opacity(0.16))
                .accessibilityIdentifier(AccessibilityIdentifier.SyncBanner.banner)
            }

            if !store.parkedMutations.isEmpty {
                let count = store.parkedMutations.count
                HStack(spacing: 10) {
                    Image(systemName: "exclamationmark.circle.fill")
                        .foregroundStyle(.orange)
                    Text(
                        count == 1
                            ? "1 change was rejected by the server and parked."
                            : "\(count) changes were rejected by the server and parked."
                    )
                    .font(.caption)
                    Spacer()
                    Button("Review…") {
                        openSettings()
                    }
                    .controlSize(.small)
                    .buttonStyle(.borderless)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(.orange.opacity(0.10))
            }

            if !store.hasConfiguredToken && !store.isIsolatedLaunch {
                HStack(spacing: 10) {
                    Image(systemName: "wifi.slash")
                        .foregroundStyle(.secondary)
                    Text("Working offline")
                        .font(.caption)
                    Spacer()
                    Button("Connect…") {
                        openSettings()
                    }
                    .controlSize(.small)
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier(AccessibilityIdentifier.SyncBanner.openSettings)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(.quinary)
                .accessibilityIdentifier(AccessibilityIdentifier.SyncBanner.banner)
            } else if !store.isPersistenceDegraded, let errorText = store.effectiveError {
                HStack(spacing: 10) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.red)
                    Text(errorText)
                        .font(.caption)
                        .lineLimit(2)
                    Spacer()
                    Button("Retry") {
                        _Concurrency.Task { await store.syncNow() }
                    }
                    .controlSize(.small)
                    .accessibilityIdentifier(AccessibilityIdentifier.SyncBanner.retry)
                    Button("Dismiss") {
                        store.clearError()
                    }
                    .controlSize(.small)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(.red.opacity(0.10))
                .accessibilityIdentifier(AccessibilityIdentifier.SyncBanner.banner)
            }
        }
    }

    private func openSettings() {
        if let onOpenSettings {
            onOpenSettings()
        } else {
            store.showsSettings = true
        }
    }
}
