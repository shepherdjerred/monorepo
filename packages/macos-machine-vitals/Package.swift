// swift-tools-version: 6.1

import PackageDescription

let package = Package(
  name: "MachineVitals",
  platforms: [.macOS(.v15)],
  products: [.executable(name: "MachineVitals", targets: ["MachineVitals"])],
  targets: [
    .systemLibrary(name: "CSQLite"),
    .target(name: "VitalsCore", dependencies: ["CSQLite"], resources: [.process("Resources")]),
    .executableTarget(name: "MachineVitals", dependencies: ["VitalsCore"]),
    .testTarget(name: "VitalsCoreTests", dependencies: ["VitalsCore"]),
  ]
)
