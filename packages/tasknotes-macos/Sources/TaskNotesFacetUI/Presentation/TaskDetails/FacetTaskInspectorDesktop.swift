#if os(macOS)
    import Foundation
    import SwiftUI
    import TaskNotesKit

    extension FacetTaskInspectorView {
        internal var desktopBody: some View {
            VStack(spacing: 0) {
                desktopTopBar
                Divider()
                GeometryReader { proxy in
                    if proxy.size.width >= 620 {
                        HStack(alignment: .top, spacing: 0) {
                            ScrollView {
                                mainContent
                                    .padding(22)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .safeAreaInset(edge: .bottom, spacing: 0) {
                                FacetCommentComposer(task: task, store: store)
                            }
                            .frame(maxWidth: .infinity, maxHeight: .infinity)

                            Divider()

                            ScrollView {
                                desktopMetadataRail
                                    .padding(18)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .frame(width: 250)
                            .frame(maxHeight: .infinity)
                            .background(FacetNativeStyle.sidebarSurface)
                        }
                    } else {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 18) {
                                mainContent
                                Divider()
                                desktopMetadataRail
                            }
                            .padding(20)
                        }
                        .safeAreaInset(edge: .bottom, spacing: 0) {
                            FacetCommentComposer(task: task, store: store)
                        }
                    }
                }
            }
        }

        private var desktopTopBar: some View {
            HStack(spacing: 8) {
                desktopBreadcrumb
                Spacer()
                desktopNavigationControls
                desktopOverflowMenu
                if let onClose {
                    Button {
                        onClose()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.subheadline.weight(.medium))
                            .frame(width: 24, height: 24)
                            .foregroundStyle(FacetNativeStyle.textSecondary)
                    }
                    .buttonStyle(.borderless)
                    .keyboardShortcut(.cancelAction)
                    .help("Close (Esc)")
                    .accessibilityLabel("Close")
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
        }

        private var desktopBreadcrumb: some View {
            let project = store.project(for: task.project_id)
            let section = task.section_id.flatMap { store.section(for: $0) }
            return HStack(spacing: 5) {
                if let project, !project.is_inbox {
                    Text("#")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(FacetNativeStyle.swatchColor(project.color))
                    Text(project.name)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(FacetNativeStyle.text)
                        .lineLimit(1)
                } else {
                    Image(systemName: "tray")
                        .font(.caption)
                        .foregroundStyle(FacetNativeStyle.textSecondary)
                    Text("Inbox")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(FacetNativeStyle.text)
                }

                if let section {
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(FacetNativeStyle.textTertiary)
                    Text(section.name)
                        .font(.subheadline)
                        .foregroundStyle(FacetNativeStyle.textSecondary)
                        .lineLimit(1)
                }
            }
            .accessibilityIdentifier("facet.inspector.breadcrumb")
        }

        @ViewBuilder
        private var desktopNavigationControls: some View {
            let currentIndex = orderedTaskIds.firstIndex(of: task.id)
            let prevId = currentIndex.flatMap { $0 > 0 ? orderedTaskIds[$0 - 1] : nil }
            let nextId = currentIndex.flatMap {
                $0 + 1 < orderedTaskIds.count ? orderedTaskIds[$0 + 1] : nil
            }
            if onNavigateTask != nil && orderedTaskIds.count > 1 {
                HStack(spacing: 2) {
                    Button {
                        if let prevId { onNavigateTask?(prevId) }
                    } label: {
                        Image(systemName: "chevron.up")
                            .frame(width: 24, height: 24)
                    }
                    .disabled(prevId == nil)
                    .help("Previous task")
                    .accessibilityLabel("Previous task")

                    Button {
                        if let nextId { onNavigateTask?(nextId) }
                    } label: {
                        Image(systemName: "chevron.down")
                            .frame(width: 24, height: 24)
                    }
                    .disabled(nextId == nil)
                    .help("Next task")
                    .accessibilityLabel("Next task")
                }
                .buttonStyle(.borderless)
                .foregroundStyle(FacetNativeStyle.textSecondary)
            }
        }

        private var desktopOverflowMenu: some View {
            Menu {
                Button(task.completed ? "Reopen Task" : "Complete Task") {
                    store.toggleTaskCompletion(task, animateListRemoval: !reducedMotion)
                }
                Divider()
                Button("Delete Task", systemImage: "trash", role: .destructive) {
                    store.deleteTask(task)
                    onClose?()
                }
                .accessibilityIdentifier(AccessibilityIdentifier.Inspector.deleteTask)
            } label: {
                Image(systemName: "ellipsis")
                    .frame(width: 24, height: 24)
                    .foregroundStyle(FacetNativeStyle.textSecondary)
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .help("More actions")
            .accessibilityLabel("More actions")
        }

        private var desktopMetadataRail: some View {
            VStack(alignment: .leading, spacing: 14) {
                projectPickerRow
                sectionPickerRow
                Divider()
                dueDateRow
                deadlinePropertyRow
                Divider()
                priorityPickerRow
                labelsPropertyRow
                recurrencePropertyRow
            }
        }
    }
#endif
