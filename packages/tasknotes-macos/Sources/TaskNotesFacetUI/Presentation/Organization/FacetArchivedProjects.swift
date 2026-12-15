import SwiftUI
import TaskNotesKit

internal struct FacetArchivedProjects: View {
    let store: FacetStore

    var body: some View {
        if !store.archivedProjects.isEmpty {
            DisclosureGroup {
                ForEach(store.archivedProjects) { project in
                    HStack {
                        Text(project.name)
                            .foregroundStyle(FacetNativeStyle.text)
                        Spacer()
                        Button("Restore") { store.archive(project, archived: false) }
                            .buttonStyle(.borderless)
                            .foregroundStyle(FacetNativeStyle.brand)
                            .accessibilityLabel("Restore \(project.name)")
                    }
                }
            } label: {
                Text("Archived Projects")
                    .foregroundStyle(FacetNativeStyle.textSecondary)
            }
        }
    }
}
