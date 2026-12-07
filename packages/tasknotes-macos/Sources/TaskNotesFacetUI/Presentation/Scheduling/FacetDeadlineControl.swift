import Foundation
import SwiftUI
import TaskNotesKit

internal struct FacetDeadlineControl: View {
    let task: Task
    let store: FacetStore
    var railStyle: Bool = false

    @State private var picking = false
    @State private var selected = Date.now

    var body: some View {
        let formattedDeadline = task.deadline.map {
            FacetNativeStyle.dueBadgeLabel(for: $0, calendar: store.calendar)
        }
        Button {
            selected =
                task.deadline.flatMap {
                    ViewerCalendar.date(fromCivil: $0, timeZone: store.calendar.timeZone)
                } ?? store.calendar.instant
            picking = true
        } label: {
            if railStyle {
                HStack(spacing: 6) {
                    Image(systemName: "flag.checkered")
                        .font(.caption)
                        .foregroundStyle(
                            formattedDeadline != nil
                                ? FacetNativeStyle.text : FacetNativeStyle.textSecondary
                        )
                    Text(formattedDeadline ?? "Add deadline")
                        .font(.subheadline)
                        .foregroundStyle(
                            formattedDeadline != nil
                                ? FacetNativeStyle.text : FacetNativeStyle.textSecondary
                        )
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(.quinary, in: .rect(cornerRadius: 6))
                .contentShape(Rectangle())
            } else {
                Label(
                    formattedDeadline.map { "Deadline · \($0)" } ?? "Deadline",
                    systemImage: "flag.checkered"
                )
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .modifier(FacetDeadlineButtonStyleModifier(railStyle: railStyle))
        .popover(isPresented: $picking) {
            VStack(alignment: .leading, spacing: 14) {
                DatePicker("Deadline", selection: $selected, displayedComponents: .date)
                    .labelsHidden()
                    .datePickerStyle(.graphical)
                    .environment(\.timeZone, store.calendar.timeZone)
                HStack {
                    if task.deadline != nil {
                        Button("Remove", role: .destructive) { save(.clear) }
                    }
                    Spacer()
                    Button("Cancel") { picking = false }
                    Button("Apply") {
                        save(
                            .set(
                                ViewerCalendar.civilDateString(
                                    for: selected, timeZone: store.calendar.timeZone)))
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(FacetNativeStyle.actionFill)
                }
            }
            .padding()
            .tint(FacetNativeStyle.brand)
            .presentationCompactAdaptation(.sheet)
            .presentationDetents([.medium, .large])
        }
    }

    private func save(_ value: FacetFieldPatch<String>) {
        store.patchTask(id: task.id, patch: FacetTaskPatch(deadline: value))
        picking = false
    }
}

private struct FacetDeadlineButtonStyleModifier: ViewModifier {
    let railStyle: Bool

    func body(content: Content) -> some View {
        if railStyle {
            content.buttonStyle(.plain)
        } else {
            content
        }
    }
}
