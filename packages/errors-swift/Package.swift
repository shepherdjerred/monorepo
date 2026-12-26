// swift-tools-version: 6.1

import PackageDescription

let strictSettings: [SwiftSetting] = [
    .swiftLanguageMode(.v6),
    .enableUpcomingFeature("ExistentialAny"),
    .enableUpcomingFeature("InternalImportsByDefault"),
]

let package = Package(
    name: "ErrorsClient",
    platforms: [.macOS(.v15), .iOS(.v18), .watchOS(.v11)],
    products: [
        .library(name: "ErrorsClient", targets: ["ErrorsClient"])
    ],
    targets: [
        .target(
            name: "ErrorsClient",
            swiftSettings: strictSettings
        ),
        .testTarget(
            name: "ErrorsClientTests",
            dependencies: ["ErrorsClient"],
            swiftSettings: strictSettings
        ),
    ]
)
