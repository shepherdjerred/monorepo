import SwiftUI

struct GenericFixtureView<T>: View {
    @State var first: Int = 1
    @State private var second: T?
    var body: some View { Text("\(first)") }
}
public struct PublicFixtureView: View {
    public init() {}
    @State public var pub: Int = 2
    @State(wrappedValue: 5) var wrapped: Int
    @State var inferredOpt: Int?
    public var body: some View { Text("\(pub)") }
}
extension Transaction { @Entry var tflag: Bool = false }
extension ContainerValues { @Entry var cflag: Int = 0 }
extension FocusedValues { @Entry var fval: String? }
extension EnvironmentValues { @Entry var noType = 3 }
#Preview(traits: .sizeThatFitsLayout) {
    @Previewable @State var count = 1
    Text("\(count)")
}
