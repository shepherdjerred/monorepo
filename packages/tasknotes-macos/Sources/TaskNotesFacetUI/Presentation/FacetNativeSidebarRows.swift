import Foundation
import SwiftUI
import TaskNotesKit

extension FacetNativeSidebar {
    internal var addTaskButton: some View {
        Button {
            windowModel.showsCapture = true
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "plus.circle.fill")
                    .foregroundStyle(FacetNativeStyle.brand)
                Text("Add Task")
                    .foregroundStyle(FacetNativeStyle.brand)
                    .fontWeight(.semibold)
                Spacer()
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets(top: 1, leading: 4, bottom: 1, trailing: 4))
        .accessibilityIdentifier(AccessibilityIdentifier.TaskList.newTask)
    }

    internal var searchButton: some View {
        Button {
            windowModel.searchFocusedRequest &+= 1
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(FacetNativeStyle.textSecondary)
                Text("Search")
                    .foregroundStyle(FacetNativeStyle.text)
                Spacer()
                Text("⌘F")
                    .font(.caption2)
                    .foregroundStyle(FacetNativeStyle.textTertiary)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets(top: 1, leading: 4, bottom: 1, trailing: 4))
    }

    internal var priorityBoardRow: some View {
        sidebarDestinationButton(
            .board,
            isHighlighted: windowModel.destination == .board,
            onSelect: nil,
            content: { isHighlighted in
                HStack(spacing: 8) {
                    Image(systemName: "rectangle.split.3x1")
                        .foregroundStyle(
                            isHighlighted
                                ? FacetNativeStyle.brand : FacetNativeStyle.textSecondary)
                    Text("Priority Board")
                        .foregroundStyle(FacetNativeStyle.text)
                        .fontWeight(isHighlighted ? .semibold : .regular)
                    Spacer()
                }
            }
        )
        .accessibilityIdentifier(AccessibilityIdentifier.sidebarDestination(.board))
    }

    internal func isHighlighted(
        destination: FacetDestination,
        isFavorite: Bool,
        inFavorites: Bool
    ) -> Bool {
        guard windowModel.destination == destination else { return false }
        guard isFavorite else { return !inFavorites }
        return inFavorites ? !preferPrimaryHighlight : preferPrimaryHighlight
    }

    internal func sidebarDestinationButton<Content: View>(
        _ destination: FacetDestination,
        isHighlighted: Bool,
        onSelect: (() -> Void)?,
        @ViewBuilder content: (Bool) -> Content
    ) -> some View {
        Button {
            onSelect?()
            windowModel.destination = destination
        } label: {
            content(isHighlighted)
                .foregroundStyle(FacetNativeStyle.text)
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    isHighlighted ? FacetNativeStyle.brand.opacity(0.16) : Color.clear,
                    in: .rect(cornerRadius: 7)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets(top: 1, leading: 4, bottom: 1, trailing: 4))
        .listRowBackground(Color.clear)
    }

    internal func sidebarSectionRow(_ section: FacetSection, badge: Int) -> some View {
        let destination = FacetDestination.section(section)
        let highlighted = windowModel.destination == destination
        return sidebarDestinationButton(
            destination,
            isHighlighted: highlighted,
            onSelect: nil,
            content: { isSelected in
                HStack(spacing: 8) {
                    Image(systemName: section.systemImage)
                        .foregroundStyle(
                            isSelected
                                ? FacetNativeStyle.brand : FacetNativeStyle.textSecondary)
                    Text(section.title)
                        .foregroundStyle(FacetNativeStyle.text)
                        .fontWeight(isSelected ? .semibold : .regular)
                    Spacer()
                    if badge > 0 {
                        Text("\(badge)")
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(
                                isSelected
                                    ? FacetNativeStyle.brand : FacetNativeStyle.textSecondary)
                    }
                }
            }
        )
        .dropDestination(for: String.self) { ids, _ in
            handleSectionDrop(ids: ids, section: section)
        }
        .accessibilityIdentifier(AccessibilityIdentifier.sidebarSection(section))
    }

    private func handleSectionDrop(ids: [String], section: FacetSection) -> Bool {
        let tasks = ids.compactMap(store.task(for:))
        guard !tasks.isEmpty else { return false }
        switch section {
        case .inbox:
            guard let inbox = store.inboxProject else { return false }
            store.moveTaskTrees(Set(tasks.map(\.id)), to: inbox.id)
            return true
        case .today:
            store.rescheduleGroup(tasks, to: store.calendar.today)
            return true
        case .upcoming, .completed, .voiceNotes:
            return false
        }
    }

    internal func projectRow(_ proj: Project, inFavorites: Bool) -> some View {
        let count = store.openTaskCount(inProject: proj.id)
        let destination = FacetDestination.project(id: proj.id)
        let highlighted = isHighlighted(
            destination: destination,
            isFavorite: proj.is_favorite,
            inFavorites: inFavorites
        )
        return sidebarDestinationButton(
            destination,
            isHighlighted: highlighted,
            onSelect: { preferPrimaryHighlight = !inFavorites },
            content: { isSelected in
                HStack(spacing: 8) {
                    Text("#")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(FacetNativeStyle.swatchColor(proj.color))
                        .frame(width: 14)
                    Text(proj.name)
                        .foregroundStyle(FacetNativeStyle.text)
                        .fontWeight(isSelected ? .semibold : .regular)
                        .lineLimit(1)
                    Spacer()
                    if count > 0 {
                        Text("\(count)")
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(
                                isSelected
                                    ? FacetNativeStyle.brand : FacetNativeStyle.textSecondary)
                    }
                }
            }
        )
        .dropDestination(for: String.self) { ids, _ in
            handleProjectDrop(ids: ids, projectId: proj.id)
        }
        .contextMenu { projectContextMenu(proj) }
        .accessibilityIdentifier(
            AccessibilityIdentifier.sidebarDestination(.project(id: proj.id))
        )
    }

    private func handleProjectDrop(ids: [String], projectId: String) -> Bool {
        let validIds = Set(ids.compactMap { store.task(for: $0)?.id })
        guard !validIds.isEmpty else { return false }
        store.moveTaskTrees(validIds, to: projectId)
        return true
    }

    @ViewBuilder
    private func projectContextMenu(_ proj: Project) -> some View {
        Button("Edit Project…") {
            onPresentModal(.editProject(proj))
        }
        Button(proj.is_favorite ? "Remove from Favorites" : "Add to Favorites") {
            store.toggleProjectFavorite(proj)
        }
        Divider()
        Button("Delete Project…", role: .destructive) {
            pendingDeletion = .project(proj)
        }
    }

    internal func labelRow(_ item: TaskNotesKit.Label, inFavorites: Bool) -> some View {
        let destination = FacetDestination.label(id: item.id)
        let highlighted = isHighlighted(
            destination: destination,
            isFavorite: item.is_favorite,
            inFavorites: inFavorites
        )
        return sidebarDestinationButton(
            destination,
            isHighlighted: highlighted,
            onSelect: { preferPrimaryHighlight = !inFavorites },
            content: { isSelected in
                HStack(spacing: 8) {
                    Image(systemName: "tag.fill")
                        .font(.caption)
                        .foregroundStyle(FacetNativeStyle.swatchColor(item.color))
                        .frame(width: 14)
                    Text("@\(item.name)")
                        .foregroundStyle(FacetNativeStyle.text)
                        .fontWeight(isSelected ? .semibold : .regular)
                        .lineLimit(1)
                    Spacer()
                }
            }
        )
        .contextMenu {
            Button("Edit Label…") { onPresentModal(.editLabel(item)) }
            Button("Delete Label…", role: .destructive) {
                pendingDeletion = .label(item)
            }
        }
        .accessibilityIdentifier(
            AccessibilityIdentifier.sidebarDestination(.label(id: item.id))
        )
    }

    internal func filterRow(_ filterItem: Filter, inFavorites: Bool) -> some View {
        let destination = FacetDestination.filter(id: filterItem.id)
        let highlighted = isHighlighted(
            destination: destination,
            isFavorite: filterItem.is_favorite,
            inFavorites: inFavorites
        )
        return sidebarDestinationButton(
            destination,
            isHighlighted: highlighted,
            onSelect: { preferPrimaryHighlight = !inFavorites },
            content: { isSelected in
                HStack(spacing: 8) {
                    Image(systemName: "line.3.horizontal.decrease.circle")
                        .font(.caption)
                        .foregroundStyle(FacetNativeStyle.swatchColor(filterItem.color))
                        .frame(width: 14)
                    Text(filterItem.name)
                        .foregroundStyle(FacetNativeStyle.text)
                        .fontWeight(isSelected ? .semibold : .regular)
                        .lineLimit(1)
                    Spacer()
                }
            }
        )
        .contextMenu {
            Button("Edit Filter…") { onPresentModal(.editFilter(filterItem)) }
            Button("Delete Filter…", role: .destructive) {
                pendingDeletion = .filter(filterItem)
            }
        }
        .accessibilityIdentifier(
            AccessibilityIdentifier.sidebarDestination(.filter(id: filterItem.id))
        )
    }

    internal func plainSectionHeader(_ title: String) -> some View {
        Text(title)
            .font(.caption.weight(.semibold))
            .foregroundStyle(FacetNativeStyle.textSecondary)
    }

    internal func sectionHeader(_ title: String, onAdd: @escaping () -> Void) -> some View {
        HStack {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(FacetNativeStyle.textSecondary)
            Spacer()
            Button(action: onAdd) {
                Image(systemName: "plus")
                    .foregroundStyle(FacetNativeStyle.textSecondary)
            }
            .buttonStyle(.borderless)
            .help("Add to \(title)")
        }
    }

    private var localOnlyLabel: String {
        #if os(macOS)
            "On this Mac"
        #else
            "On this iPad"
        #endif
    }

    internal var sidebarSyncFooter: some View {
        HStack(spacing: 8) {
            Circle()
                .fill(
                    store.hasConfiguredToken
                        ? (store.effectiveError == nil
                            ? FacetNativeStyle.success : FacetNativeStyle.error)
                        : FacetNativeStyle.warning
                )
                .frame(width: 7, height: 7)

            Text(
                store.isSyncing
                    ? "Syncing…"
                    : (store.pendingOutboxCount > 0
                        ? "\(store.pendingOutboxCount) pending"
                        : (store.effectiveError != nil
                            ? "Sync needs attention"
                            : (store.hasConfiguredToken ? "Synced" : localOnlyLabel)))
            )
            .font(.caption2)
            .foregroundStyle(FacetNativeStyle.textSecondary)
            .lineLimit(1)

            Spacer()

            Button {
                onOpenSettings()
            } label: {
                Image(systemName: "gearshape")
                    .foregroundStyle(FacetNativeStyle.textSecondary)
            }
            .buttonStyle(.borderless)
            .help("Settings (⌘,)")
            .accessibilityLabel("Settings")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(FacetNativeStyle.sidebarSurface)
        .overlay(alignment: .top) {
            Divider()
        }
    }
}
