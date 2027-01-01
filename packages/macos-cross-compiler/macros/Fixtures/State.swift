import SwiftUI

@Observable final class Model { var count = 0 }
struct StateFixtureView: View {
    @State private var first: Int = 1
    @State private var second: String?
    @State var model = Model()
    @State private var items: [Int]
    @State(initialValue: 3) private var delta: Int
    init() { _items = State(initialValue: []) }
    var body: some View {
        Text("\(first) \(second ?? "") \(items.count) \(delta)").onTapGesture {
            first += 1
            second = "x"
            model.count += 1
        }.sheet(isPresented: .constant(false)) { EmptyView() }
    }
}
extension EnvironmentValues {
    @Entry var myFlag: Bool = false
    @Entry var maybe: String?
}
#Preview { StateFixtureView() }
#Preview("Named") { StateFixtureView() }
