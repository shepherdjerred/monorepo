#if os(iOS)
    import Foundation
    import SwiftUI
    import TaskNotesKit

    extension FacetCaptureForm {
        internal var mobileFormContent: some View {
            let preview = parsedPreview
            return VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("Quick Add")
                        .font(.headline)
                    Spacer()
                    Button("Done") {
                        resetDraft()
                        close()
                    }
                    .disabled(saving)
                    .accessibilityIdentifier("facet.quickAdd.close")
                    .keyboardShortcut(.cancelAction)
                }

                FacetCaptureTitleField(
                    text: $draft.rawInput,
                    tokens: preview.tokens,
                    focusRequest: keyboardRequest,
                    makeLiteral: { draft.literalTokens.insert($0) },
                    submit: submitTask
                )
                .disabled(saveError != nil)

                TextField("Description", text: $draft.descriptionText, axis: .vertical)
                    .font(.subheadline)
                    .foregroundStyle(FacetNativeStyle.text)
                    .lineLimit(1...4)
                    .textFieldStyle(.plain)
                    .accessibilityIdentifier("facet.quickAdd.description")

                if !draft.rawInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                    !preview.chips.isEmpty
                {
                    parsedChipsStrip(preview.chips)
                }

                if !preview.tokens.isEmpty || !draft.literalTokens.isEmpty {
                    tokenCorrectionMenu(preview: preview)
                }

                mobileChipRow(preview: preview)

                Divider()

                mobileFooterBar(preview: preview)

                if let saveError {
                    Text(saveError)
                        .font(.caption)
                        .foregroundStyle(.red)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let lastCaptureReceipt, lastCaptureReceipt == store.toastReceiptID {
                    FacetUndoNotice(store: store)
                }
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .topLeading)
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
            .sheet(isPresented: $showingDeadlinePopover) {
                mobileDeadlineSheet
            }
            .sheet(isPresented: $showingLabelsPopover) {
                mobileLabelsSheet
            }
        }

        private func mobileChipRow(preview: FacetParsedCapture) -> some View {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    mobileDateChip(preview: preview)
                    mobilePriorityChip(preview: preview)
                    mobileDeadlineChip(preview: preview)
                    mobileLabelsChip
                }
                .padding(.vertical, 2)
            }
        }

        private func mobileDateChip(preview: FacetParsedCapture) -> some View {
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
                mobileChipLabel(
                    icon: "calendar",
                    title: effectiveDue.map {
                        FacetNativeStyle.dueBadgeLabel(for: $0, calendar: store.calendar)
                    } ?? "Date",
                    color: effectiveDue.map {
                        FacetNativeStyle.dueDateColor(for: $0, calendar: store.calendar)
                    } ?? FacetNativeStyle.textSecondary
                )
            }
            .accessibilityLabel("Date")
        }

        private func mobilePriorityChip(preview: FacetParsedCapture) -> some View {
            let effectivePriority =
                Priority(rawValue: draft.selectedPriorityOverride) ?? preview.priority

            return Menu {
                ForEach(Priority.allCases, id: \.self) { level in
                    Button(FacetNativeStyle.priorityFullTitle(level)) {
                        draft.selectedPriorityOverride = level.rawValue
                    }
                }
            } label: {
                mobileChipLabel(
                    icon: effectivePriority == .p4 ? "flag" : "flag.fill",
                    title: effectivePriority == .p4
                        ? "Priority" : FacetNativeStyle.priorityTitle(effectivePriority),
                    color: effectivePriority == .p4
                        ? FacetNativeStyle.textSecondary
                        : FacetNativeStyle.priorityColor(effectivePriority)
                )
            }
            .accessibilityLabel("Priority")
        }

        private func mobileDeadlineChip(preview: FacetParsedCapture) -> some View {
            let effectiveDeadline = draft.overrideDeadline ?? preview.deadline
            return Button {
                deadlinePickerDate =
                    effectiveDeadline.flatMap {
                        ViewerCalendar.date(fromCivil: $0, timeZone: store.calendar.timeZone)
                    } ?? store.calendar.instant
                showingDeadlinePopover = true
            } label: {
                mobileChipLabel(
                    icon: "flag.checkered",
                    title: effectiveDeadline.map {
                        FacetNativeStyle.dueBadgeLabel(for: $0, calendar: store.calendar)
                    } ?? "Deadline",
                    color: effectiveDeadline != nil
                        ? FacetNativeStyle.text : FacetNativeStyle.textSecondary
                )
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Deadline")
        }

        private var mobileLabelsChip: some View {
            Button {
                showingLabelsPopover = true
            } label: {
                let count = draft.selectedLabelIds.count
                mobileChipLabel(
                    icon: "tag",
                    title: count == 0 ? "Labels" : "\(count) label\(count == 1 ? "" : "s")",
                    color: count > 0 ? FacetNativeStyle.brand : FacetNativeStyle.textSecondary
                )
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Labels")
        }

        private func mobileChipLabel(icon: String, title: String, color: Color) -> some View {
            HStack(spacing: 5) {
                Image(systemName: icon)
                    .font(.caption)
                Text(title)
                    .font(.caption.weight(.medium))
            }
            .foregroundStyle(color)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(.quinary, in: .capsule)
            .overlay(
                Capsule()
                    .strokeBorder(FacetNativeStyle.separator, lineWidth: 1)
            )
            .fixedSize(horizontal: true, vertical: false)
        }

        private func mobileFooterBar(preview: FacetParsedCapture) -> some View {
            let isDisabled = (pendingSave == nil && preview.isEmpty) || saving
            return controlsLayout {
                mobileProjectFooterPicker(preview: preview)

                if !stackControls { Spacer() }

                Button(action: submitTask) {
                    HStack(spacing: 6) {
                        Image(systemName: "arrow.up")
                            .font(.subheadline.weight(.semibold))
                        Text(saveError == nil ? "Add Task" : "Retry save")
                            .font(.subheadline.weight(.semibold))
                    }
                    .foregroundStyle(
                        isDisabled
                            ? FacetNativeStyle.textSecondary
                            : FacetNativeStyle.color(FacetDesignTokens.light.surfaces.check)
                    )
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .frame(maxWidth: stackControls ? .infinity : nil)
                    .background(
                        isDisabled ? FacetNativeStyle.brandPill : FacetNativeStyle.actionFill,
                        in: .capsule
                    )
                    .overlay(
                        Capsule()
                            .strokeBorder(
                                isDisabled ? FacetNativeStyle.brand.opacity(0.35) : Color.clear,
                                lineWidth: 1
                            )
                    )
                }
                .buttonStyle(.plain)
                .disabled(isDisabled)
                .keyboardShortcut(.defaultAction)
                .accessibilityLabel(saveError == nil ? "Add Task" : "Retry save")
            }
        }

        private func mobileProjectFooterPicker(preview: FacetParsedCapture) -> some View {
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
                        .lineLimit(1)
                    Image(systemName: "chevron.down")
                        .font(.caption2)
                        .foregroundStyle(FacetNativeStyle.textSecondary)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(.quinary, in: .capsule)
            }
            .accessibilityLabel("Project: \(displayName)")
        }

        private var mobileDeadlineSheet: some View {
            NavigationStack {
                VStack(alignment: .leading, spacing: 12) {
                    DatePicker(
                        "Deadline",
                        selection: $deadlinePickerDate,
                        displayedComponents: .date
                    )
                    .labelsHidden()
                    .datePickerStyle(.graphical)
                    .environment(\.timeZone, store.calendar.timeZone)
                    Spacer()
                }
                .padding()
                .navigationTitle("Deadline")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        if draft.overrideDeadline != nil {
                            Button("Clear", role: .destructive) {
                                draft.overrideDeadline = nil
                                showingDeadlinePopover = false
                            }
                        } else {
                            Button("Cancel") { showingDeadlinePopover = false }
                        }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Apply") {
                            draft.overrideDeadline = ViewerCalendar.civilDateString(
                                for: deadlinePickerDate, timeZone: store.calendar.timeZone)
                            showingDeadlinePopover = false
                        }
                    }
                }
            }
            .tint(FacetNativeStyle.brand)
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }

        private var mobileLabelsSheet: some View {
            NavigationStack {
                List {
                    if store.activeLabels.isEmpty {
                        Text("No labels yet")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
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
                .navigationTitle("Labels")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { showingLabelsPopover = false }
                    }
                }
            }
            .tint(FacetNativeStyle.brand)
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
    }
#endif
