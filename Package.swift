// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "AppProvisionKit",
    platforms: [
        .iOS(.v17),
        .macOS(.v14),
        .macCatalyst(.v17),
        .tvOS(.v17),
        .watchOS(.v10),
        .visionOS(.v1)
    ],
    products: [
        .library(
            name: "AppProvisionKit",
            targets: ["AppProvisionKit"]
        )
    ],
    targets: [
        .target(
            name: "AppProvisionKit",
            path: "Sources/AppProvisionKit"
        ),
        .testTarget(
            name: "AppProvisionKitTests",
            dependencies: ["AppProvisionKit"],
            path: "Tests/AppProvisionKitTests"
        )
    ]
)
