// swift-tools-version:5.9
// Built by Hari - MIT License
// PCMSensors: unprivileged macOS sensor readers (ported from exelban/stats, MIT; see THIRD-PARTY notices) as a library,
// plus the pcm-mac-helper CLI used as a test and tooling target.
// PCMSensorsCore is the portable part (sensor tables, LiveSample parsing, JSON encoding) and also builds on Windows/Linux,
// where only that target and its tests are declared (the IOKit/SMC/IOReport code is macOS-only).
import PackageDescription

var products: [Product] = [
    .library(name: "PCMSensorsCore", targets: ["PCMSensorsCore"]),
]
var targets: [Target] = [
    .target(name: "PCMSensorsCore", path: "Sources/PCMSensorsCore"),
    .testTarget(name: "PCMSensorsCoreTests", dependencies: ["PCMSensorsCore"], path: "Tests/PCMSensorsCoreTests"),
]

#if os(macOS)
products += [
    .library(name: "PCMSensors", targets: ["PCMSensors"]),
    .executable(name: "pcm-mac-helper", targets: ["pcm-mac-helper"]),
]
targets += [
    // Objective-C reader plus prototypes for the private IOHID / IOReport APIs.
    .target(
        name: "CPCMBridge",
        path: "Sources/CPCMBridge",
        cSettings: [.unsafeFlags(["-fobjc-arc"])],
        linkerSettings: [.linkedFramework("IOKit"), .linkedFramework("CoreFoundation"), .linkedLibrary("IOReport")]
    ),
    .target(
        name: "PCMSensors",
        dependencies: ["CPCMBridge", "PCMSensorsCore"],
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
    ),
]
#endif

let package = Package(
    name: "PCMSensors",
    platforms: [.macOS(.v13)],
    products: products,
    targets: targets
)
