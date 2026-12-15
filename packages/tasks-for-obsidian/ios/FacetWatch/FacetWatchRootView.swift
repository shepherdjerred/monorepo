import SwiftUI
import TaskNotesKit

internal enum FacetWatchPage: Hashable {
    case today
    case inbox
    case recordVoiceNote
    case recentVoiceNotes
}

internal struct FacetWatchRootView: View {
    let watchStore: FacetWatchStore
    let voiceSession: WatchVoiceNoteSession
    let recorder: WatchVoiceNoteRecorder
    let launchCoordinator: WatchRecordingLaunchCoordinator

    @State private var selectedPage: FacetWatchPage = .today
    @State private var showingQuickCapture = false

    var body: some View {
        TabView(selection: $selectedPage) {
            todayTab
                .tag(FacetWatchPage.today)
            inboxTab
                .tag(FacetWatchPage.inbox)
            WatchRecordView(
                recorder: recorder,
                session: voiceSession,
                launchCoordinator: launchCoordinator
            )
            .tag(FacetWatchPage.recordVoiceNote)
            WatchRecentNotesView(session: voiceSession)
                .tag(FacetWatchPage.recentVoiceNotes)
        }
        .tabViewStyle(.page)
        .tint(FacetWatchStyle.brand)
        .onChange(of: launchCoordinator.startRecordingRequestID, initial: true) { _, newValue in
            if newValue != nil {
                selectedPage = .recordVoiceNote
            }
        }
        .sheet(isPresented: $showingQuickCapture) {
            FacetWatchQuickCaptureView(watchStore: watchStore) {
                showingQuickCapture = false
            }
        }
    }

    private var todayTab: some View {
        NavigationStack {
            List {
                if !watchStore.overdueTasks.isEmpty {
                    Section {
                        ForEach(watchStore.overdueTasks) { task in
                            watchTaskRow(task)
                        }
                    } header: {
                        HStack(spacing: 4) {
                            Image(systemName: "exclamationmark.circle.fill")
                                .foregroundStyle(FacetWatchStyle.overdue)
                            Text("Overdue · \(watchStore.overdueTasks.count)")
                                .foregroundStyle(FacetWatchStyle.overdue)
                        }
                    }
                }

                Section {
                    if watchStore.dueTodayTasks.isEmpty && watchStore.overdueTasks.isEmpty {
                        emptyStateView(
                            icon: "checkmark.seal.fill",
                            title: "All clear",
                            message: "No tasks left for today."
                        )
                    } else if watchStore.dueTodayTasks.isEmpty {
                        Text("No additional tasks due today.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(watchStore.dueTodayTasks) { task in
                            watchTaskRow(task)
                        }
                    }
                } header: {
                    Text("Today · \(watchStore.todayDay.stats.today)")
                }
            }
            .navigationTitle("Today")
            .toolbar { quickCaptureToolbar }
            .safeAreaInset(edge: .bottom) { undoBanner }
        }
    }

    private var inboxTab: some View {
        NavigationStack {
            List {
                if watchStore.inboxTasks.isEmpty {
                    emptyStateView(
                        icon: "tray.fill",
                        title: "Inbox clear",
                        message: "Tap + to capture a task."
                    )
                } else {
                    ForEach(watchStore.inboxTasks) { task in
                        watchTaskRow(task)
                    }
                }
            }
            .navigationTitle("Inbox")
            .toolbar { quickCaptureToolbar }
            .safeAreaInset(edge: .bottom) { undoBanner }
        }
    }

    @ToolbarContentBuilder
    private var quickCaptureToolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Button {
                showingQuickCapture = true
            } label: {
                Image(systemName: "plus")
                    .font(.body.weight(.semibold))
            }
            .tint(FacetWatchStyle.actionFill)
            .accessibilityLabel("Quick Add Task")
        }
    }

    @ViewBuilder
    private var undoBanner: some View {
        if let candidate = watchStore.undoCandidate {
            HStack(spacing: 6) {
                Button {
                    watchStore.undoLastCompletion()
                } label: {
                    Label("Undo", systemImage: "arrow.uturn.backward")
                        .font(.caption2.weight(.semibold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(FacetWatchStyle.actionFill)
                .accessibilityLabel("Undo completing \(candidate.title)")

                Button {
                    watchStore.dismissUndo()
                } label: {
                    Image(systemName: "xmark")
                        .font(.caption2.weight(.semibold))
                }
                .buttonStyle(.bordered)
                .accessibilityLabel("Dismiss undo")
            }
            .padding(.horizontal, 6)
            .padding(.bottom, 2)
        }
    }

    private func watchTaskRow(_ task: FacetWidgetTask) -> some View {
        Button {
            watchStore.completeTask(task)
        } label: {
            HStack(alignment: .top, spacing: 8) {
                Circle()
                    .strokeBorder(FacetWatchStyle.priorityColor(task.priority), lineWidth: 2)
                    .background(
                        Circle().fill(
                            FacetWatchStyle.priorityColor(task.priority)
                                .opacity(FacetDesignTokens.priorityTintOpacity)
                        )
                    )
                    .frame(width: 20, height: 20)
                    .padding(.top, 2)

                VStack(alignment: .leading, spacing: 2) {
                    Text(task.title)
                        .font(.footnote.weight(.medium))
                        .lineLimit(2)
                        .foregroundStyle(.primary)

                    HStack(spacing: 5) {
                        if let dateLabel = task.dateLabel {
                            Text(dateLabel)
                                .font(.caption2)
                                .foregroundStyle(
                                    dateLabel == "Overdue" ? FacetWatchStyle.overdue : .secondary
                                )
                        }
                        if let project = task.project {
                            Text("#\(project)")
                                .font(.caption2)
                                .foregroundStyle(FacetWatchStyle.brand)
                                .lineLimit(1)
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(accessibilityDescription(for: task))
        .accessibilityHint("Double tap to complete")
    }

    private func emptyStateView(icon: String, title: String, message: String) -> some View {
        VStack(spacing: 6) {
            Image(systemName: icon)
                .font(.title3)
                .foregroundStyle(FacetWatchStyle.success)
            Text(title)
                .font(.footnote.weight(.semibold))
            Text(message)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 12)
        .listRowBackground(Color.clear)
    }

    private func accessibilityDescription(for task: FacetWidgetTask) -> String {
        var parts = [task.title]
        if task.priority != "P4" {
            parts.append("Priority \(task.priority)")
        }
        if let dateLabel = task.dateLabel {
            parts.append(dateLabel)
        }
        if let project = task.project {
            parts.append("Project \(project)")
        }
        return parts.joined(separator: ", ")
    }
}
