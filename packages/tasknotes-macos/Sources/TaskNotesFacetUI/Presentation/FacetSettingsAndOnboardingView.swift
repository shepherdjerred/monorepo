import Foundation
public import SwiftUI
import TaskNotesKit

/// Facet Server Connection, Rejected Changes, Sensory Feedback, and Appearance settings.
public struct FacetSettingsAndOnboardingView: View {
    private let store: FacetStore
    private let embeddedInTab: Bool
    @Environment(\.dismiss) private var dismiss

    @State private var urlInput: String
    @State private var tokenInput: String = ""
    @State private var statusFeedback: String?
    @State private var confirmServerSwitch = false
    @State private var confirmDisconnect = false

    public init(store: FacetStore, embeddedInTab: Bool = false) {
        self.store = store
        self.embeddedInTab = embeddedInTab
        _urlInput = State(initialValue: store.serverURLString)
    }

    public var body: some View {
        Form {
            SwiftUI.Section("Facet Sync Server") {
                TextField("Server URL", text: $urlInput)
                    .autocorrectionDisabled()
                    #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.URL)
                    #endif
                    .accessibilityIdentifier(AccessibilityIdentifier.settingsServerURL)

                SecureField(
                    store.hasConfiguredToken
                        ? "API Bearer Token (saved in Keychain — enter to replace)"
                        : "API Bearer Token",
                    text: $tokenInput
                )
                .accessibilityIdentifier(AccessibilityIdentifier.settingsServerToken)

                connectionActionButtons

                connectionStatusRow
            }

            if !store.parkedMutations.isEmpty {
                parkedMutationsSection
            }

            SwiftUI.Section("Sensory Feedback") {
                Toggle(
                    "Sound effects",
                    isOn: Binding(
                        get: { store.feedback.soundsEnabled },
                        set: { store.feedback.setSoundsEnabled($0) }
                    )
                )
                #if os(iOS)
                    Toggle(
                        "Haptic feedback",
                        isOn: Binding(
                            get: { store.feedback.hapticsEnabled },
                            set: { store.feedback.setHapticsEnabled($0) }
                        )
                    )
                #else
                    Toggle(
                        "Force Touch trackpad haptics",
                        isOn: Binding(
                            get: { store.feedback.hapticsEnabled },
                            set: { store.feedback.setHapticsEnabled($0) }
                        )
                    )
                #endif
                if let prefError = store.feedback.preferenceError {
                    Label(prefError, systemImage: "exclamationmark.triangle")
                        .font(.caption)
                        .foregroundStyle(.red)
                }
            }

            #if os(iOS)
                SwiftUI.Section("Swipe Actions") {
                    FacetSwipeActionSettings()
                }
            #endif

            SwiftUI.Section("Appearance") {
                FacetAppearanceSettings()
            }

            #if os(macOS)
                SwiftUI.Section("Startup") {
                    FacetLaunchAtLoginToggle()
                }
            #endif
        }
        .formStyle(.grouped)
        .navigationTitle("Settings")
        .toolbar {
            if !embeddedInTab {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .alert("Discard Unsynced Changes?", isPresented: $confirmServerSwitch) {
            Button("Switch & Discard", role: .destructive) {
                submitConnection(discardUnsyncedChanges: true)
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            let unsynced = store.pendingOutboxCount + store.parkedMutations.count
            Text(
                "You have \(unsynced) unsynced local change(s). "
                    + "Switching servers resets the local cache and permanently discards them."
            )
        }
        .alert("Disconnect Sync Server?", isPresented: $confirmDisconnect) {
            Button("Disconnect", role: .destructive) {
                store.disconnectServer()
                statusFeedback = "Cleared stored token from Keychain."
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(
                "This clears the stored API token from Keychain and switches Facet to offline-only mode."
            )
        }
        .accessibilityIdentifier(AccessibilityIdentifier.settings)
        .tint(FacetNativeStyle.brand)
    }

    private func submitConnection(discardUnsyncedChanges: Bool) {
        _Concurrency.Task {
            let ok = await store.saveConnection(
                urlString: urlInput,
                apiToken: tokenInput,
                discardUnsyncedChanges: discardUnsyncedChanges
            )
            if ok {
                tokenInput = ""
                statusFeedback = "Connected and synced."
            } else {
                statusFeedback = nil
            }
        }
    }

    private var parkedMutationsSection: some View {
        SwiftUI.Section("Rejected Changes (\(store.parkedMutations.count))") {
            ForEach(store.parkedMutations) { entry in
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(
                            entry.targetTitle.map { "\(entry.commandDescription): \($0)" }
                                ?? entry.commandDescription
                        )
                        .font(.subheadline.weight(.medium))
                        Spacer()
                        Button("Retry") {
                            _Concurrency.Task { await store.retryParkedMutation(id: entry.id) }
                        }
                        .controlSize(.small)
                        .disabled(store.isSyncing)
                        Button("Discard", role: .destructive) {
                            store.discardParkedMutation(id: entry.id)
                        }
                        .controlSize(.small)
                        .disabled(store.isSyncing)
                    }
                    Text(entry.rejectionReason)
                        .font(.caption)
                        .foregroundStyle(.red)
                    if let dep = entry.dependsOnParkedTempID {
                        Text("Depends on parked creation \(dep)")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.vertical, 2)
            }

            if store.parkedMutations.count > 1 {
                HStack(spacing: 12) {
                    Button("Retry All") {
                        _Concurrency.Task { await store.retryAllParkedMutations() }
                    }
                    .disabled(store.isSyncing)
                    Button("Discard All", role: .destructive) {
                        store.discardAllParkedMutations()
                    }
                    .disabled(store.isSyncing)
                }
            }
        }
    }

    @ViewBuilder
    private var connectionStatusRow: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Circle()
                    .fill(
                        store.hasConfiguredToken
                            ? (store.effectiveError == nil ? Color.green : Color.red)
                            : Color.orange
                    )
                    .frame(width: 8, height: 8)
                Text(
                    store.hasConfiguredToken
                        ? (store.isSyncing ? "Syncing…" : "Connected to \(store.serverURLString)")
                        : "Offline-only mode (no API token in Keychain)"
                )
                .font(.caption)
                .foregroundStyle(.secondary)
            }

            Text(
                "Pending outbox commands: \(store.pendingOutboxCount)"
                    + (store.parkedMutations.isEmpty
                        ? "" : " · Parked: \(store.parkedMutations.count)")
                    + (store.syncToken.map { " · Cursor: \($0)" } ?? "")
            )
            .font(.caption2.monospacedDigit())
            .foregroundStyle(.secondary)

            if let persistenceWarning = store.persistenceWarning {
                Text(persistenceWarning)
                    .font(.caption)
                    .foregroundStyle(.orange)
            }

            if let errorText = store.effectiveError {
                Text(errorText)
                    .font(.caption)
                    .foregroundStyle(.red)
            } else if let statusFeedback {
                Text(statusFeedback)
                    .font(.caption)
                    .foregroundStyle(.green)
            }
        }
    }
}

extension FacetSettingsAndOnboardingView {
    @ViewBuilder
    fileprivate var connectionActionButtons: some View {
        #if os(iOS)
            Button {
                handleConnectTap()
            } label: {
                Text(store.hasConfiguredToken ? "Save & Sync Now" : "Connect Server")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(FacetNativeStyle.actionFill)
            .disabled(store.isSyncing)
            .accessibilityIdentifier(AccessibilityIdentifier.settingsConnect)

            if store.hasConfiguredToken {
                Button("Sync Now") {
                    _Concurrency.Task { await store.syncNow() }
                }
                .disabled(store.isSyncing || store.isPersistenceDegraded)
                .accessibilityIdentifier(AccessibilityIdentifier.settingsSyncNow)

                Button("Disconnect", role: .destructive) {
                    confirmDisconnect = true
                }
                .accessibilityIdentifier("facet.settings.disconnect")
            }
        #else
            HStack(spacing: 10) {
                Button(store.hasConfiguredToken ? "Save & Sync Now" : "Connect Server") {
                    handleConnectTap()
                }
                .buttonStyle(.borderedProminent)
                .tint(FacetNativeStyle.actionFill)
                .disabled(store.isSyncing)
                .accessibilityIdentifier(AccessibilityIdentifier.settingsConnect)

                if store.hasConfiguredToken {
                    Button("Sync Now") {
                        _Concurrency.Task { await store.syncNow() }
                    }
                    .disabled(store.isSyncing || store.isPersistenceDegraded)
                    .accessibilityIdentifier(AccessibilityIdentifier.settingsSyncNow)

                    Button("Disconnect", role: .destructive) {
                        confirmDisconnect = true
                    }
                    .accessibilityIdentifier("facet.settings.disconnect")
                }
            }
        #endif
    }

    private func handleConnectTap() {
        if store.requiresServerSwitchConfirmation(for: urlInput) {
            confirmServerSwitch = true
        } else {
            submitConnection(discardUnsyncedChanges: false)
        }
    }
}
