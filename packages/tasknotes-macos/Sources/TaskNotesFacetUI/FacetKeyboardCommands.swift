public import SwiftUI
import TaskNotesKit

/// Shared hardware keyboard commands for macOS and iPadOS Magic Keyboard scenes.
///
/// Routes window-scoped shortcuts (`⌘N`, `⌘K`, `⌘F`, `⌘1–5`, `⌥⌘S`, `⌥⌘I`, `⇧⌘C`, `⌘⌫`, `⌘R`)
/// to whichever window currently publishes `\.facetWindowCommands` via `FocusedValues`, while
/// keeping Undo (`⌘Z`) synchronized with the shared `FacetStore` undo stack.
public struct FacetKeyboardCommands: Commands {
    @Environment(\.openWindow) private var openWindow
    @FocusedValue(\.facetWindowCommands) private var window: FacetWindowCommandActions?

    private let store: FacetStore
    private let workspaceSceneID: String
    private let onQuickAddPanel: (@MainActor () -> Void)?
    private let canUndoText: (@MainActor () -> Bool)?
    private let performTextUndo: (@MainActor () -> Void)?
    private let performTextRedo: (@MainActor () -> Void)?

    public init(
        store: FacetStore,
        workspaceSceneID: String = "facet.workspace",
        onQuickAddPanel: (@MainActor () -> Void)? = nil,
        canUndoText: (@MainActor () -> Bool)? = nil,
        performTextUndo: (@MainActor () -> Void)? = nil,
        performTextRedo: (@MainActor () -> Void)? = nil
    ) {
        self.store = store
        self.workspaceSceneID = workspaceSceneID
        self.onQuickAddPanel = onQuickAddPanel
        self.canUndoText = canUndoText
        self.performTextUndo = performTextUndo
        self.performTextRedo = performTextRedo
    }

    public var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("New Window") { openWindow(id: workspaceSceneID) }
            Button("New Task") { window?.newTask() }
                .keyboardShortcut("n")
                .disabled(window == nil)
            if let onQuickAddPanel {
                Button("Quick Add…") { onQuickAddPanel() }
                    .keyboardShortcut("n", modifiers: [.command, .shift])
            }
        }
        CommandGroup(after: .pasteboard) {
            Divider()
            Button("Delete") { window?.delete() }
                .keyboardShortcut(.delete, modifiers: .command)
                .disabled(window?.hasSelection != true)
        }
        CommandGroup(after: .textEditing) {
            Divider()
            Button("Command Palette…") { window?.toggleCommandPalette() }
                .keyboardShortcut("k", modifiers: .command)
                .disabled(window == nil)
            Button("Find…") { window?.find() }
                .keyboardShortcut("f")
                .disabled(window == nil)
        }
        CommandGroup(replacing: .undoRedo) {
            Button("Undo") {
                if canUndoText?() == true {
                    performTextUndo?()
                } else {
                    store.undoLast()
                }
            }
            .keyboardShortcut("z", modifiers: .command)
            .disabled(!store.canUndo && canUndoText?() != true)

            Button("Redo") {
                performTextRedo?()
            }
            .keyboardShortcut("z", modifiers: [.command, .shift])
            .disabled(canUndoText?() != true)
        }
        SidebarCommands()
        #if os(macOS)
            ToolbarCommands()
        #endif
        CommandGroup(after: .sidebar) {
            Button("Toggle Sidebar") {
                window?.toggleSidebar()
            }
            .keyboardShortcut("s", modifiers: [.command, .option])
            .disabled(window == nil)
            Button(window?.inspectorPresented == true ? "Close Task" : "Open Task") {
                window?.toggleInspector()
            }
            .keyboardShortcut("i", modifiers: [.command, .option])
            .disabled(window?.hasSelection != true)
            Divider()
            Button("Inbox") { window?.navigate("inbox") }
                .keyboardShortcut("1")
                .disabled(window == nil)
            Button("Today") { window?.navigate("today") }
                .keyboardShortcut("2")
                .disabled(window == nil)
            Button("Upcoming") { window?.navigate("upcoming") }
                .keyboardShortcut("3")
                .disabled(window == nil)
            Button("Completed") { window?.navigate("completed") }
                .keyboardShortcut("4")
                .disabled(window == nil)
            Button("Board") { window?.navigate("board") }
                .keyboardShortcut("5")
                .disabled(window == nil)
            Button("Sync Now") { window?.refresh() }
                .keyboardShortcut("r")
                .disabled(window == nil)
        }
        CommandMenu("Task") {
            Button("Complete") { window?.complete() }
                .keyboardShortcut("c", modifiers: [.command, .shift])
                .disabled(window?.hasSelection != true)
        }
    }

    /// Builds window-scoped command actions shared by macOS and iPadOS scenes.
    public static func makeWindowActions(
        store: FacetStore,
        windowModel: FacetWindowModel,
        reducedMotion: Bool,
        find: @escaping @MainActor () -> Void
    ) -> FacetWindowCommandActions {
        let selectedTask = windowModel.selectedTaskId.flatMap { store.task(for: $0) }
        let hasMulti = !windowModel.selectedTaskIds.isEmpty
        return FacetWindowCommandActions(
            hasSelection: selectedTask != nil || hasMulti,
            inspectorPresented: windowModel.showsInspector,
            newTask: { windowModel.showsCapture = true },
            delete: {
                if !windowModel.selectedTaskIds.isEmpty {
                    store.bulkDeleteTasks(windowModel.selectedTaskIds)
                    windowModel.clearMultiSelection()
                } else if let selectedTask {
                    store.deleteTask(selectedTask)
                    windowModel.reconcileWithStore()
                }
            },
            complete: {
                if !windowModel.selectedTaskIds.isEmpty {
                    store.bulkCompleteTasks(windowModel.selectedTaskIds)
                    windowModel.clearMultiSelection()
                } else if let selectedTask {
                    store.toggleTaskCompletion(selectedTask, animateListRemoval: !reducedMotion)
                }
            },
            find: find,
            toggleInspector: {
                if selectedTask != nil { windowModel.showsInspector.toggle() }
            },
            toggleCommandPalette: {
                windowModel.showsCommandPalette.toggle()
            },
            toggleSidebar: {
                windowModel.sidebarCollapsed.toggle()
            },
            navigate: { target in
                if let destination = Self.navigationDestination(for: target) {
                    windowModel.destination = destination
                }
            },
            refresh: {
                _Concurrency.Task { await store.syncNow() }
            }
        )
    }

    private static let navigationTargets: [String: FacetDestination] = [
        "inbox": .section(.inbox),
        "today": .section(.today),
        "upcoming": .section(.upcoming),
        "completed": .section(.completed),
        "voice-notes": .section(.voiceNotes),
        "board": .board,
    ]

    private static func navigationDestination(for target: String) -> FacetDestination? {
        navigationTargets[target]
    }
}
