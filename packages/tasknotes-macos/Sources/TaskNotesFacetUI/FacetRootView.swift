import Foundation
public import SwiftUI
import TaskNotesKit

public struct FacetRootView: View {
    @State private var store: FacetStore
    @State private var windowModel: FacetWindowModel
    @State private var presentedModal: FacetPresentedEntityModal?
    @State private var sceneID = UUID()
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    #if os(iOS)
        @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif
    private let onOpenSettings: (@MainActor () -> Void)?
    private let afterStart: (@MainActor () async -> Void)?

    public init(
        store: FacetStore = FacetStore(),
        windowModel: FacetWindowModel? = nil,
        onOpenSettings: (@MainActor () -> Void)? = nil,
        afterStart: (@MainActor () async -> Void)? = nil
    ) {
        self.store = store
        self.windowModel = windowModel ?? store.defaultWindowModel
        self.onOpenSettings = onOpenSettings
        self.afterStart = afterStart
    }

    private var toastAnimation: Animation {
        let milliseconds =
            store.undoToastMessage != nil
            ? FacetNativeStyle.tokens.motion.milliseconds.toastEnter
            : FacetNativeStyle.tokens.motion.milliseconds.toastExit
        return .easeOut(duration: milliseconds / 1_000)
    }

    private func openSettingsSurface() {
        if let onOpenSettings {
            onOpenSettings()
        } else {
            windowModel.showsSettings = true
        }
    }

    public var body: some View {
        ZStack(alignment: .bottom) {
            #if os(macOS)
                FacetNativeWorkspace(
                    store: store,
                    windowModel: windowModel,
                    isExternalModalPresented: presentedModal != nil,
                    onPresentModal: { presentedModal = $0 },
                    onOpenSettings: openSettingsSurface
                )
            #else
                if horizontalSizeClass == .regular {
                    FacetNativeWorkspace(
                        store: store,
                        windowModel: windowModel,
                        isExternalModalPresented: presentedModal != nil,
                        onPresentModal: { presentedModal = $0 },
                        onOpenSettings: openSettingsSurface
                    )
                } else {
                    FacetMobileWorkspace(
                        store: store,
                        windowModel: windowModel,
                        isExternalModalPresented: presentedModal != nil,
                        onPresentModal: { presentedModal = $0 }
                    )
                }
            #endif

            if !windowModel.showsCapture && windowModel.selectedTaskIds.isEmpty {
                FacetUndoNotice(store: store)
                    #if os(iOS)
                        .padding(.bottom, horizontalSizeClass == .regular ? 24 : 136)
                    #else
                        .padding(.bottom, 18)
                    #endif
            }
        }
        .animation(toastAnimation, value: store.undoToastMessage)
        .task {
            await store.start()
            store.feedback.setSceneActive(scenePhase == .active, sceneID: sceneID)
            if !store.isIsolatedLaunch {
                store.setSceneActive(scenePhase == .active, sceneID: sceneID)
            }
            await afterStart?()
        }
        .onChange(of: scenePhase) {
            store.feedback.setSceneActive(scenePhase == .active, sceneID: sceneID)
            guard !store.isIsolatedLaunch else { return }
            store.setSceneActive(scenePhase == .active, sceneID: sceneID)
            guard scenePhase == .active else { return }
            store.calendar = ViewerCalendar()
            if store.hasConfiguredToken {
                _Concurrency.Task { await store.syncNow() }
            }
        }
        .onDisappear {
            store.feedback.setSceneActive(false, sceneID: sceneID)
            guard !store.isIsolatedLaunch else { return }
            store.setSceneActive(false, sceneID: sceneID)
        }
        .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in
            if !store.isIsolatedLaunch { store.calendar = ViewerCalendar() }
        }
        .onOpenURL { url in
            windowModel.handleURL(url)
        }
        .onChange(of: windowModel.showsSettings) {
            if windowModel.showsSettings, let onOpenSettings {
                windowModel.showsSettings = false
                onOpenSettings()
            }
        }
        .sheet(isPresented: $windowModel.showsCapture) {
            FacetCaptureForm(
                store: store,
                windowModel: windowModel,
                close: { windowModel.showsCapture = false }
            )
            #if os(macOS)
                .frame(minWidth: 520, minHeight: 210)
            #else
                .presentationDragIndicator(.visible)
            #endif
        }
        .sheet(isPresented: $windowModel.showsSettings) {
            NavigationStack {
                FacetSettingsAndOnboardingView(store: store)
            }
            #if os(macOS)
                .frame(minWidth: 520, minHeight: 460)
            #endif
        }
        .sheet(item: $presentedModal) { modal in
            FacetEntityModalSheet(modal: modal, store: store, windowModel: windowModel)
        }
        .modifier(FacetAppearanceScope())
    }
}

internal struct FacetUndoNotice: View {
    let store: FacetStore

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOverEnabled

    var body: some View {
        Group {
            if let message = store.undoToastMessage {
                let receipt = store.toastReceiptID
                FacetUndoToastView(
                    message: message,
                    canUndo: receipt != nil && receipt == store.localStore.latestUndoEntry?.id,
                    onUndo: { store.undoAction(for: receipt) },
                    onDismiss: { store.dismissUndoToast() }
                )
                .onHover { store.setUndoToastHovered($0) }
                .transition(
                    FacetSlideFadeTransition(edge: .bottom, reducedMotion: reduceMotion)
                )
            }
        }
        .onChange(of: voiceOverEnabled, initial: true) {
            store.setUndoToastVoiceOverRunning(voiceOverEnabled)
        }
    }
}
