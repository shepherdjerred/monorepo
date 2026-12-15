#if os(macOS)
    import Foundation
    import SwiftUI
    import TaskNotesKit

    extension FacetCaptureForm {
        internal var desktopFormContent: some View {
            let preview = parsedPreview
            return VStack(alignment: .leading, spacing: 10) {
                FacetCaptureTitleField(
                    text: $draft.rawInput,
                    tokens: preview.tokens,
                    focusRequest: keyboardRequest,
                    makeLiteral: { draft.literalTokens.insert($0) },
                    submit: submitTask
                )
                .frame(height: 28)
                .disabled(saveError != nil)

                TextField("Description", text: $draft.descriptionText, axis: .vertical)
                    .font(.subheadline)
                    .foregroundStyle(FacetNativeStyle.text)
                    .lineLimit(1...3)
                    .textFieldStyle(.plain)

                if !draft.rawInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                    !preview.chips.isEmpty
                {
                    parsedChipsStrip(preview.chips)
                }

                if !preview.tokens.isEmpty || !draft.literalTokens.isEmpty {
                    tokenCorrectionMenu(preview: preview)
                }

                desktopChipRow(preview: preview)

                Divider()

                desktopFooterBar(preview: preview)

                if let saveError { Text(saveError).font(.caption).foregroundStyle(.red) }
            }
            .padding(16)
            .tint(FacetNativeStyle.brand)
            .onAppear { applyPendingCaptureText() }
            .onDisappear {
                if !retainedPanel {
                    windowModel.captureSectionId = nil
                    windowModel.captureDestination = nil
                }
            }
            .onChange(of: windowModel.pendingCaptureText) { applyPendingCaptureText() }
            .onChange(of: draft.rawInput) { old, new in
                draft.literalTokens = FacetCaptureToken.reposition(
                    draft.literalTokens, afterEditing: old, to: new)
            }
            .onChange(of: focusRequest) { keyboardRequest += 1 }
        }

        private func desktopFooterBar(preview: FacetParsedCapture) -> some View {
            HStack(spacing: 10) {
                projectFooterPicker(preview: preview)
                Spacer()
                Button("Cancel") {
                    resetDraft()
                    close()
                }
                .disabled(saving)
                .accessibilityIdentifier("facet.quickAdd.close")
                .keyboardShortcut(.cancelAction)

                Button(action: submitTask) {
                    Label(saveError == nil ? "Add Task" : "Retry save", systemImage: "arrow.up")
                }
                .buttonStyle(.borderedProminent)
                .tint(FacetNativeStyle.actionFill)
                .disabled((pendingSave == nil && preview.isEmpty) || saving)
                .keyboardShortcut(.defaultAction)
            }
        }

        private func desktopChipRow(preview: FacetParsedCapture) -> some View {
            HStack(spacing: 6) {
                dateChipMenu(preview: preview)
                priorityChipMenu(preview: preview)
                deadlineChipButton(preview: preview)
                labelsChipButton
            }
        }

        private func dateChipMenu(preview: FacetParsedCapture) -> some View {
            let effectiveDue = draft.overrideDueDate ?? preview.dueDate
            let weekday = store.calendar.gregorianCalendar.component(
                .weekday, from: store.calendar.instant)
            let nextMonday = store.calendar.addingDays((8 - weekday) % 7 + 1)

            return Menu {
                Button("Today") { draft.overrideDueDate = store.calendar.today }
                Button("Tomorrow") { draft.overrideDueDate = store.calendar.addingDays(1) }
                Button("Next Week") { draft.overrideDueDate = nextMonday }
                if effectiveDue != nil {
                    Divider()
                    Button("No Date", role: .destructive) { draft.overrideDueDate = nil }
                }
            } label: {
                chipMenuLabel(
                    icon: "calendar",
                    title: effectiveDue.map {
                        FacetNativeStyle.dueBadgeLabel(for: $0, calendar: store.calendar)
                    } ?? "Date",
                    color: effectiveDue.map {
                        FacetNativeStyle.dueDateColor(for: $0, calendar: store.calendar)
                    } ?? FacetNativeStyle.textSecondary
                )
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .modifier(FacetCaptureChipChrome())
        }

        private func priorityChipMenu(preview: FacetParsedCapture) -> some View {
            let effectivePriority =
                Priority(rawValue: draft.selectedPriorityOverride) ?? preview.priority

            return Menu {
                ForEach(Priority.allCases, id: \.self) { level in
                    Button(FacetNativeStyle.priorityFullTitle(level)) {
                        draft.selectedPriorityOverride = level.rawValue
                    }
                }
            } label: {
                chipMenuLabel(
                    icon: effectivePriority == .p4 ? "flag" : "flag.fill",
                    title: effectivePriority == .p4
                        ? "Priority" : FacetNativeStyle.priorityTitle(effectivePriority),
                    color: effectivePriority == .p4
                        ? FacetNativeStyle.textSecondary
                        : FacetNativeStyle.priorityColor(effectivePriority)
                )
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .modifier(FacetCaptureChipChrome())
        }

        private func deadlineChipButton(preview: FacetParsedCapture) -> some View {
            let effectiveDeadline = draft.overrideDeadline ?? preview.deadline
            return Button {
                deadlinePickerDate =
                    effectiveDeadline.flatMap {
                        ViewerCalendar.date(fromCivil: $0, timeZone: store.calendar.timeZone)
                    } ?? store.calendar.instant
                showingDeadlinePopover = true
            } label: {
                chipMenuLabel(
                    icon: "flag.checkered",
                    title: effectiveDeadline.map {
                        FacetNativeStyle.dueBadgeLabel(for: $0, calendar: store.calendar)
                    } ?? "Deadline",
                    color: effectiveDeadline != nil
                        ? FacetNativeStyle.text : FacetNativeStyle.textSecondary
                )
                .modifier(FacetCaptureChipChrome())
            }
            .buttonStyle(.plain)
            .popover(isPresented: $showingDeadlinePopover) {
                VStack(alignment: .leading, spacing: 10) {
                    DatePicker(
                        "Deadline",
                        selection: $deadlinePickerDate,
                        displayedComponents: .date
                    )
                    .labelsHidden()
                    .datePickerStyle(.graphical)
                    .environment(\.timeZone, store.calendar.timeZone)
                    HStack {
                        if draft.overrideDeadline != nil {
                            Button("Clear", role: .destructive) {
                                draft.overrideDeadline = nil
                                showingDeadlinePopover = false
                            }
                        }
                        Spacer()
                        Button("Apply") {
                            draft.overrideDeadline = ViewerCalendar.civilDateString(
                                for: deadlinePickerDate, timeZone: store.calendar.timeZone)
                            showingDeadlinePopover = false
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(FacetNativeStyle.actionFill)
                    }
                }
                .padding(12)
                .tint(FacetNativeStyle.brand)
            }
        }

        private var labelsChipButton: some View {
            Button {
                showingLabelsPopover = true
            } label: {
                let count = draft.selectedLabelIds.count
                chipMenuLabel(
                    icon: "tag",
                    title: count == 0 ? "Labels" : "\(count) label\(count == 1 ? "" : "s")",
                    color: count > 0 ? FacetNativeStyle.brand : FacetNativeStyle.textSecondary
                )
                .modifier(FacetCaptureChipChrome())
            }
            .buttonStyle(.plain)
            .popover(isPresented: $showingLabelsPopover) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Labels").font(.headline)
                    if store.activeLabels.isEmpty {
                        Text("No labels yet").font(.caption).foregroundStyle(.secondary)
                    } else {
                        ForEach(store.activeLabels) { item in
                            Toggle(
                                "@\(item.name)",
                                isOn: Binding(
                                    get: { draft.selectedLabelIds.contains(item.id) },
                                    set: { enabled in
                                        if enabled {
                                            draft.selectedLabelIds.insert(item.id)
                                        } else {
                                            draft.selectedLabelIds.remove(item.id)
                                        }
                                    }
                                )
                            )
                        }
                    }
                }
                .padding(12)
                .frame(minWidth: 200)
                .tint(FacetNativeStyle.brand)
            }
        }

        private func chipMenuLabel(icon: String, title: String, color: Color) -> some View {
            HStack(spacing: 4) {
                Image(systemName: icon)
                    .font(.caption)
                Text(title)
                    .font(.caption.weight(.medium))
            }
            .foregroundStyle(color)
        }

        private func projectFooterPicker(preview: FacetParsedCapture) -> some View {
            let effectiveProjectId =
                draft.selectedProjectOverride.isEmpty
                ? preview.projectId : draft.selectedProjectOverride
            let project = store.project(for: effectiveProjectId) ?? store.inboxProject
            let displayName = project?.name ?? "Inbox"
            let dotColor =
                (project?.is_inbox == false)
                ? FacetNativeStyle.swatchColor(project?.color)
                : FacetNativeStyle.textSecondary

            return Menu {
                ForEach(store.activeProjects) { item in
                    Button {
                        draft.selectedProjectOverride = item.id
                    } label: {
                        Text(item.is_inbox ? "Inbox" : "# \(item.name)")
                    }
                }
            } label: {
                HStack(spacing: 5) {
                    if project?.is_inbox == false {
                        Text("#")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(dotColor)
                    } else {
                        Image(systemName: "tray")
                            .font(.caption)
                            .foregroundStyle(dotColor)
                    }
                    Text(displayName)
                        .font(.subheadline)
                        .foregroundStyle(FacetNativeStyle.text)
                    Image(systemName: "chevron.down")
                        .font(.caption2)
                        .foregroundStyle(FacetNativeStyle.textSecondary)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(.quinary, in: .rect(cornerRadius: 6))
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
        }
    }

    private struct FacetCaptureChipChrome: ViewModifier {
        func body(content: Content) -> some View {
            content
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(.quinary, in: .rect(cornerRadius: 6))
                .overlay(
                    RoundedRectangle(cornerRadius: 6)
                        .strokeBorder(FacetNativeStyle.separator, lineWidth: 1)
                )
        }
    }
#endif
