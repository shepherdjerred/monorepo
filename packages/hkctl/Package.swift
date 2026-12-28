// swift-tools-version: 6.1

import PackageDescription

let strictSwiftSettings: [SwiftSetting] = [
    .swiftLanguageMode(.v6),
    .enableUpcomingFeature("ExistentialAny"),
    .enableUpcomingFeature("InternalImportsByDefault"),
]

let package = Package(
    name: "HKCTL",
    platforms: [
        .macOS(.v15),
        .iOS(.v18),
    ],
    products: [
        .library(name: "HKCTLCore", targets: ["HKCTLCore"])
    ],
    dependencies: [
        .package(path: "../errors-swift")
    ],
    targets: [
        .target(
            name: "HKCTLCore",
            dependencies: [
                .product(name: "ErrorsClient", package: "errors-swift")
            ],
            path: "Sources/HKCTLCore",
            swiftSettings: strictSwiftSettings,
        ),
        .testTarget(
            name: "HKCTLCoreTests",
            dependencies: [
                "HKCTLCore",
                .product(name: "ErrorsClient", package: "errors-swift"),
            ],
            path: "Tests/HKCTLCoreTests",
            swiftSettings: strictSwiftSettings,
        ),
    ],
)
