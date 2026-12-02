// swift-tools-version:5.9
// Built by Hari - MIT License
// PC Manager for macOS: menu bar app + window. Pure SwiftPM (no Xcode project); build.sh assembles the .app bundle.
import PackageDescription

let package = Package(
    name: "PCManager",
    platforms: [.macOS(.v13)],
    dependencies: [
        .package(path: "Packages/PCMSensors"),
        // Nearby share: vendored from HariAI (SwiftPM cannot depend on a repo sub-folder). See Packages/Nearby/VENDORED.md.
        .package(path: "Packages/Nearby"),
        .package(url: "https://github.com/sparkle-project/Sparkle", from: "2.6.0")
    ],
    targets: [
        .executableTarget(
            name: "PCManager",
            dependencies: [
                .product(name: "PCMSensors", package: "PCMSensors"),
                .product(name: "Nearby", package: "Nearby"),
                .product(name: "Sparkle", package: "Sparkle")
            ],
            path: "Sources/PCManager",
            // The .app bundle keeps Sparkle.framework in Contents/Frameworks.
            linkerSettings: [.unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"])]
        ),
        .testTarget(
            name: "PCManagerTests",
            dependencies: ["PCManager"],
            path: "Tests/PCManagerTests"
        )
    ]
)
