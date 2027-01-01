import SwiftUI

struct StateAccessFixture: View {
    @State var optionalValue: Int?
    @State var counts: [Int]
    @State fileprivate var flag: Int = 0
    var body: some View { Text("") }
}
