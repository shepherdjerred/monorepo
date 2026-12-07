import Foundation
import SwiftUI
import TaskNotesKit

internal struct FacetUpcomingWeekStripView: View {
    let store: FacetStore
    let windowModel: FacetWindowModel

    @State private var showingMonthPicker = false
    @Environment(\.dynamicTypeSize) private var textSize

    init(store: FacetStore, windowModel: FacetWindowModel? = nil) {
        self.store = store
        self.windowModel = windowModel ?? store.defaultWindowModel
    }

    private var accessibilityLayout: Bool { textSize.isAccessibilitySize }

    private var selectedDateValue: Date {
        ViewerCalendar.date(
            fromCivil: windowModel.upcomingSelectedDate ?? store.calendar.today,
            timeZone: store.calendar.timeZone
        ) ?? store.calendar.instant
    }

    private var monthYearTitle: String {
        selectedDateValue.formatted(
            Date.FormatStyle(timeZone: store.calendar.timeZone)
                .month(.wide)
                .year()
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if accessibilityLayout {
                monthJumpButton
                navigationControls
                ScrollViewReader { scroll in
                    ScrollView(.horizontal, showsIndicators: false) { days }
                        .onChange(of: windowModel.upcomingSelectedDayOffset, initial: true) {
                            scroll.scrollTo(windowModel.upcomingSelectedDayOffset, anchor: .center)
                        }
                }
            } else {
                HStack(alignment: .center) {
                    monthJumpButton
                    Spacer()
                    navigationControls
                }
                days.simultaneousGesture(
                    DragGesture(minimumDistance: 36).onEnded { drag in
                        guard abs(drag.translation.width) > abs(drag.translation.height) else {
                            return
                        }
                        windowModel.upcomingSelectedDayOffset += drag.translation.width < 0 ? 7 : -7
                        store.feedback.triggerSelection()
                    }
                )
            }
        }
    }

    private var monthJumpButton: some View {
        Button {
            showingMonthPicker.toggle()
        } label: {
            HStack(spacing: 4) {
                Text(monthYearTitle)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(FacetNativeStyle.text)
                Image(systemName: "chevron.down")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(FacetNativeStyle.textSecondary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .popover(isPresented: $showingMonthPicker) {
            VStack(alignment: .trailing, spacing: 10) {
                DatePicker(
                    "Jump to date",
                    selection: Binding(
                        get: { selectedDateValue },
                        set: { nextDate in
                            windowModel.upcomingSelectedDate = ViewerCalendar.civilDateString(
                                for: nextDate,
                                timeZone: store.calendar.timeZone
                            )
                            showingMonthPicker = false
                        }
                    ),
                    displayedComponents: .date
                )
                .labelsHidden()
                .datePickerStyle(.graphical)
                .environment(\.timeZone, store.calendar.timeZone)
            }
            .padding(12)
            .tint(FacetNativeStyle.brand)
        }
        .accessibilityLabel("Jump to date, \(monthYearTitle)")
    }

    private var navigationControls: some View {
        HStack(spacing: 0) {
            weekButton(-1)
            Divider().frame(height: 16)
            Button("Today") {
                windowModel.upcomingSelectedDate = nil
                store.feedback.triggerSelection()
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(
                windowModel.upcomingSelectedDayOffset == 0
                    ? FacetNativeStyle.textTertiary : FacetNativeStyle.text
            )
            .disabled(windowModel.upcomingSelectedDayOffset == 0)
            .padding(.horizontal, 10)
            .frame(height: 28)
            .buttonStyle(.plain)
            .accessibilityLabel("Return to today")
            Divider().frame(height: 16)
            weekButton(1)
        }
        .background(.quinary, in: .rect(cornerRadius: 7))
        .overlay(
            RoundedRectangle(cornerRadius: 7)
                .strokeBorder(FacetNativeStyle.separator, lineWidth: 1)
        )
    }

    private var days: some View {
        let slots = store.upcomingWeekSlots(for: windowModel)
        return HStack(spacing: 4) {
            ForEach(slots) { slot in
                let selected = windowModel.upcomingSelectedDayOffset == slot.offset
                let isToday = slot.civilDate == store.calendar.today
                Button {
                    if windowModel.upcomingSelectedDayOffset != slot.offset {
                        windowModel.upcomingSelectedDayOffset = slot.offset
                        store.feedback.triggerSelection()
                    }
                } label: {
                    VStack(spacing: 4) {
                        Text(slot.weekdayShort)
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(
                                selected
                                    ? Color.white
                                    : (isToday
                                        ? FacetNativeStyle.brand : FacetNativeStyle.textSecondary)
                            )
                        Text(slot.dayNumber)
                            .font(.headline.monospacedDigit())
                            .foregroundStyle(
                                selected
                                    ? Color.white
                                    : (isToday ? FacetNativeStyle.brand : FacetNativeStyle.text)
                            )
                        Circle()
                            .fill(
                                slot.taskCount > 0
                                    ? (selected ? Color.white : FacetNativeStyle.brand)
                                    : Color.clear
                            )
                            .frame(width: 5, height: 5)
                    }
                    .fixedSize(horizontal: accessibilityLayout, vertical: true)
                    .frame(
                        minWidth: accessibilityLayout ? 74 : nil,
                        maxWidth: accessibilityLayout ? nil : .infinity
                    )
                    .padding(.vertical, 8)
                    .background(
                        selected ? FacetNativeStyle.actionFill : Color.clear,
                        in: .rect(cornerRadius: 8)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 8)
                            .strokeBorder(
                                isToday && !selected
                                    ? FacetNativeStyle.brand.opacity(0.45) : Color.clear,
                                lineWidth: 1
                            )
                    )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier(slot.civilDate)
                .accessibilityLabel(dayName(slot.civilDate))
                .accessibilityValue(slot.taskCount == 1 ? "1 task" : "\(slot.taskCount) tasks")
                .accessibilityAddTraits(selected ? .isSelected : [])
                .facetCaptureTarget(.day(slot.civilDate))
                .dropDestination(for: String.self) { ids, _ in
                    let tasks = ids.compactMap(store.task(for:))
                    guard !tasks.isEmpty else { return false }
                    store.rescheduleGroup(tasks, to: slot.civilDate)
                    return true
                }
                .id(slot.offset)
            }
        }
    }

    private func dayName(_ civil: String) -> String {
        guard let date = ViewerCalendar.date(fromCivil: civil, timeZone: store.calendar.timeZone)
        else { return civil }
        return date.formatted(
            Date.FormatStyle(date: .complete, time: .omitted, timeZone: store.calendar.timeZone))
    }

    private func weekButton(_ direction: Int) -> some View {
        Button {
            windowModel.upcomingSelectedDayOffset += direction * 7
            store.feedback.triggerSelection()
        } label: {
            Image(systemName: direction < 0 ? "chevron.left" : "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(FacetNativeStyle.textSecondary)
                .frame(width: 28, height: 28)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(direction < 0 ? "Previous week" : "Next week")
    }
}
