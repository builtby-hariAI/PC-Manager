// swift-tools-version:5.9
// Built by Hari - MIT License
// PCMSensors: unprivileged macOS sensor readers (ported from exelban/stats, MIT; see THIRD-PARTY notices) as a library,
// plus the pcm-mac-helper CLI used as a test and tooling target.
import PackageDescription

let package = Package(
    name: "PCMSensors",
    platforms: [.macOS(.v13)],
    products: [
        .library(name: "PCMSensors", targets: ["PCMSensors"]),
        .executable(name: "pcm-mac-helper", targets: ["pcm-mac-helper"])
    ],
    targets: [
        // Objective-C reader plus prototypes for the private IOHID / IOReport APIs.
        .target(
            name: "CPCMBridge",
            path: "Sources/CPCMBridge",
            cSettings: [.unsafeFlags(["-fobjc-arc"])],
            linkerSettings: [.linkedFramework("IOKit"), .linkedFramework("CoreFoundation"), .linkedLibrary("IOReport")]
        ),
        .target(
            name: "PCMSensors",
            dependencies: ["CPCMBridge"],
            path: "Sources/PCMSensors",
            linkerSettings: [.linkedFramework("IOKit")]
        ),
        .executableTarget(
            name: "pcm-mac-helper",
            dependencies: ["PCMSensors"],
            path: "Sources/pcm-mac-helper"
        ),
        .testTarget(
            name: "PCMSensorsTests",
            dependencies: ["PCMSensors"],
            path: "Tests/PCMSensorsTests"
        )
    ]
)
