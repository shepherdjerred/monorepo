// swift-tools-version: 6.1

import PackageDescription

let package = Package(
    name: "MachineVitals",
    platforms: [.macOS(.v15)],
    products: [.executable(name: "MachineVitals", targets: ["MachineVitals"])],
    dependencies: [
        .package(path: "../errors-swift")
    ],
    targets: [
        .systemLibrary(name: "CSQLite"),
        .target(
            name: "VitalsCore",
            dependencies: [
                "CSQLite",
                .product(name: "ErrorsClient", package: "errors-swift"),
            ],
            resources: [.process("Resources")]
        ),
        .executableTarget(name: "MachineVitals", dependencies: ["VitalsCore"]),
        .testTarget(name: "VitalsCoreTests", dependencies: ["VitalsCore"]),
    ]
)
