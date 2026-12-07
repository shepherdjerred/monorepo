#if os(macOS)
    import Foundation
    import SwiftUI
    import TaskNotesKit

    private enum FacetPaletteEntryKind {
        case action
        case view
        case project
        case label
        case filter
        case task
    }

    private struct FacetPaletteEntry: Identifiable {
        let id: String
        let title: String
        let subtitle: String
        let systemImage: String
        let iconColor: Color
        let kind: FacetPaletteEntryKind
        let perform: () -> Void
    }

    internal struct FacetCommandPaletteView: View {
        let store: FacetStore
        let windowModel: FacetWindowModel
        let onOpenSettings: () -> Void
        let onClose: () -> Void

        @State private var query = ""
        @State private var selectedIndex = 0
        @FocusState private var queryFocused: Bool

        private var trimmedQuery: String {
            query.trimmingCharacters(in: .whitespacesAndNewlines)
        }

        private var entries: [FacetPaletteEntry] {
            var all = actionEntries + viewEntries + projectEntries + labelEntries + filterEntries
            let needle = trimmedQuery
            if !needle.isEmpty {
                all.append(contentsOf: matchingTaskEntries(for: needle))
                return all.filter {
                    $0.title.localizedStandardContains(needle)
                        || $0.subtitle.localizedStandardContains(needle)
                }
            }
            return Array(all.prefix(18))
        }

        var body: some View {
            let visible = entries
            ZStack(alignment: .top) {
                Color.black.opacity(0.28)
                    .ignoresSafeArea()
                    .onTapGesture { onClose() }

                paletteCard(visible: visible)
                    .padding(.top, 76)
            }
            .onAppear {
                selectedIndex = 0
                queryFocused = true
            }
            .onChange(of: query) {
                selectedIndex = 0
            }
            .onKeyPress(.downArrow) {
                guard !visible.isEmpty else { return .ignored }
                selectedIndex = min(visible.count - 1, selectedIndex + 1)
                return .handled
            }
            .onKeyPress(.upArrow) {
                guard !visible.isEmpty else { return .ignored }
                selectedIndex = max(0, selectedIndex - 1)
                return .handled
            }
            .onKeyPress(.escape) {
                onClose()
                return .handled
            }
            .accessibilityIdentifier("facet.commandPalette")
        }

        private func paletteCard(visible: [FacetPaletteEntry]) -> some View {
            VStack(spacing: 0) {
                HStack(spacing: 10) {
                    Image(systemName: "magnifyingglass")
                        .foregroundStyle(FacetNativeStyle.textSecondary)
                        .font(.body)
                    TextField("Jump to view, project, task, or action…", text: $query)
                        .textFieldStyle(.plain)
                        .font(.title3)
                        .focused($queryFocused)
                        .onSubmit { executeSelected(in: visible) }
                        .accessibilityIdentifier("facet.commandPalette.query")
                    Text("ESC")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(FacetNativeStyle.textSecondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(.quaternary, in: .rect(cornerRadius: 4))
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 14)

                Divider()

                if visible.isEmpty {
                    Text("No matching commands, projects, or tasks")
                        .font(.subheadline)
                        .foregroundStyle(FacetNativeStyle.textSecondary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 28)
                } else {
                    resultsList(visible: visible)
                }
            }
            .frame(width: 540)
            .background(FacetNativeStyle.elevatedSurface, in: .rect(cornerRadius: 12))
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(FacetNativeStyle.separator, lineWidth: 1)
            )
            .shadow(color: .black.opacity(0.24), radius: 24, y: 12)
        }

        private func resultsList(visible: [FacetPaletteEntry]) -> some View {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 2) {
                        ForEach(Array(visible.enumerated()), id: \.element.id) { index, entry in
                            let active = index == selectedIndex
                            Button {
                                execute(entry)
                            } label: {
                                HStack(spacing: 10) {
                                    Image(systemName: entry.systemImage)
                                        .foregroundStyle(entry.iconColor)
                                        .frame(width: 18)
                                    Text(entry.title)
                                        .font(.body)
                                        .foregroundStyle(FacetNativeStyle.text)
                                        .lineLimit(1)
                                    Spacer()
                                    Text(entry.subtitle)
                                        .font(.caption)
                                        .foregroundStyle(FacetNativeStyle.textSecondary)
                                        .lineLimit(1)
                                }
                                .padding(.horizontal, 12)
                                .padding(.vertical, 8)
                                .background(
                                    active ? FacetNativeStyle.brand.opacity(0.16) : Color.clear,
                                    in: .rect(cornerRadius: 7)
                                )
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .id(index)
                        }
                    }
                    .padding(8)
                }
                .frame(maxHeight: 340)
                .onChange(of: selectedIndex) {
                    proxy.scrollTo(selectedIndex, anchor: .center)
                }
            }
        }

        private func executeSelected(in visible: [FacetPaletteEntry]) {
            guard !visible.isEmpty else { return }
            let clamped = max(0, min(selectedIndex, visible.count - 1))
            execute(visible[clamped])
        }

        private func execute(_ entry: FacetPaletteEntry) {
            onClose()
            entry.perform()
        }
    }

    extension FacetCommandPaletteView {
        fileprivate var actionEntries: [FacetPaletteEntry] {
            var items: [FacetPaletteEntry] = [
                FacetPaletteEntry(
                    id: "action.newTask",
                    title: "Add Task",
                    subtitle: "Quick Add (⌘N)",
                    systemImage: "plus.circle.fill",
                    iconColor: FacetNativeStyle.brand,
                    kind: .action,
                    perform: { windowModel.showsCapture = true }
                ),
                FacetPaletteEntry(
                    id: "action.toggleSidebar",
                    title: windowModel.sidebarCollapsed ? "Show Sidebar" : "Hide Sidebar",
                    subtitle: "View (M or ⌥⌘S)",
                    systemImage: "sidebar.left",
                    iconColor: FacetNativeStyle.textSecondary,
                    kind: .action,
                    perform: { windowModel.sidebarCollapsed.toggle() }
                ),
                FacetPaletteEntry(
                    id: "action.sync",
                    title: "Sync Now",
                    subtitle: "Server Sync (⌘R)",
                    systemImage: "arrow.clockwise",
                    iconColor: FacetNativeStyle.textSecondary,
                    kind: .action,
                    perform: { _Concurrency.Task { await store.syncNow() } }
                ),
                FacetPaletteEntry(
                    id: "action.settings",
                    title: "Open Settings",
                    subtitle: "Preferences (⌘,)",
                    systemImage: "gearshape",
                    iconColor: FacetNativeStyle.textSecondary,
                    kind: .action,
                    perform: onOpenSettings
                ),
            ]
            if store.canUndo {
                items.append(
                    FacetPaletteEntry(
                        id: "action.undo",
                        title: "Undo Last Task Change",
                        subtitle: "Edit (⌘Z)",
                        systemImage: "arrow.uturn.backward",
                        iconColor: FacetNativeStyle.brand,
                        kind: .action,
                        perform: { store.undoLast() }
                    )
                )
            }
            return items
        }

        fileprivate var viewEntries: [FacetPaletteEntry] {
            [
                FacetPaletteEntry(
                    id: "view.inbox",
                    title: "Inbox",
                    subtitle: "View (⌘1)",
                    systemImage: FacetSection.inbox.systemImage,
                    iconColor: FacetNativeStyle.textSecondary,
                    kind: .view,
                    perform: { windowModel.destination = .section(.inbox) }
                ),
                FacetPaletteEntry(
                    id: "view.today",
                    title: "Today",
                    subtitle: "View (⌘2)",
                    systemImage: FacetSection.today.systemImage,
                    iconColor: FacetNativeStyle.brand,
                    kind: .view,
                    perform: { windowModel.destination = .section(.today) }
                ),
                FacetPaletteEntry(
                    id: "view.upcoming",
                    title: "Upcoming",
                    subtitle: "View (⌘3)",
                    systemImage: FacetSection.upcoming.systemImage,
                    iconColor: FacetNativeStyle.textSecondary,
                    kind: .view,
                    perform: { windowModel.destination = .section(.upcoming) }
                ),
                FacetPaletteEntry(
                    id: "view.completed",
                    title: "Completed",
                    subtitle: "View (⌘4)",
                    systemImage: FacetSection.completed.systemImage,
                    iconColor: FacetNativeStyle.textSecondary,
                    kind: .view,
                    perform: { windowModel.destination = .section(.completed) }
                ),
                FacetPaletteEntry(
                    id: "view.board",
                    title: "Priority Board",
                    subtitle: "View (⌘5)",
                    systemImage: "rectangle.split.3x1",
                    iconColor: FacetNativeStyle.textSecondary,
                    kind: .view,
                    perform: { windowModel.destination = .board }
                ),
            ]
        }

        fileprivate var projectEntries: [FacetPaletteEntry] {
            store.userProjects.map { project in
                FacetPaletteEntry(
                    id: "project.\(project.id)",
                    title: project.name,
                    subtitle: "Project",
                    systemImage: "number",
                    iconColor: FacetNativeStyle.swatchColor(project.color),
                    kind: .project,
                    perform: { windowModel.destination = .project(id: project.id) }
                )
            }
        }

        fileprivate var labelEntries: [FacetPaletteEntry] {
            store.activeLabels.map { item in
                FacetPaletteEntry(
                    id: "label.\(item.id)",
                    title: "@\(item.name)",
                    subtitle: "Label",
                    systemImage: "tag.fill",
                    iconColor: FacetNativeStyle.swatchColor(item.color),
                    kind: .label,
                    perform: { windowModel.destination = .label(id: item.id) }
                )
            }
        }

        fileprivate var filterEntries: [FacetPaletteEntry] {
            store.activeFilters.map { item in
                FacetPaletteEntry(
                    id: "filter.\(item.id)",
                    title: item.name,
                    subtitle: "Filter · \(item.query)",
                    systemImage: "line.3.horizontal.decrease.circle",
                    iconColor: FacetNativeStyle.swatchColor(item.color),
                    kind: .filter,
                    perform: { windowModel.destination = .filter(id: item.id) }
                )
            }
        }

        fileprivate func matchingTaskEntries(for needle: String) -> [FacetPaletteEntry] {
            store.workspaceTasks(matching: needle, includeCompleted: false)
                .prefix(12)
                .map { task in
                    let projectName = store.project(for: task.project_id)?.name ?? "Inbox"
                    return FacetPaletteEntry(
                        id: "task.\(task.id)",
                        title: task.title,
                        subtitle: projectName,
                        systemImage: "circle",
                        iconColor: FacetNativeStyle.priorityColor(task.priority),
                        kind: .task,
                        perform: { windowModel.selectTask(task.id, openInspector: true) }
                    )
                }
        }
    }
#endif
