// Built by Hari - MIT License
// pcm-mac-helper: unprivileged macOS sensor reader (CLI over the PCMSensors library; kept as a test and tooling target).
//   pcm-mac-helper snapshot            one JSON object, then exit
//   pcm-mac-helper stream --interval 2 newline-delimited JSON; exits when stdin closes or on SIGTERM
//   pcm-mac-helper static              slow-changing facts, once
// Schema: PC-Manager docs/MAC.md section 3. Third-party notices: docs/THIRD-PARTY-MAC.md.

import Foundation
import PCMSensors

func emit(_ s: String) {
    print(s)
    fflush(stdout)
}

func nowSeconds() -> Double {
    return Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000_000
}

func usage() -> Never {
    FileHandle.standardError.write("usage: pcm-mac-helper snapshot | stream [--interval SECONDS] | static\n".data(using: .utf8)!)
    exit(2)
}

func parseInterval(_ args: [String]) -> Double {
    var value = 2.0
    var i = 0
    while i < args.count {
        let a = args[i]
        if a == "--interval", i + 1 < args.count {
            value = Double(args[i + 1]) ?? value
            i += 1
        } else if a.hasPrefix("--interval=") {
            value = Double(a.dropFirst("--interval=".count)) ?? value
        }
        i += 1
    }
    return min(max(value, 0.5), 3600)
}

let args = Array(CommandLine.arguments.dropFirst())
guard let command = args.first else { usage() }

switch command {
case "snapshot":
    let c = Collector(intervalSec: 0)
    Thread.sleep(forTimeInterval: 0.25)   // IOReport and CPU load need two samples
    emit(jsonLine(c.collect(), pretty: false))
    exit(0)

case "static":
    emit(jsonLine(staticInfo(), pretty: false))
    exit(0)

case "stream":
    let interval = parseInterval(Array(args.dropFirst()))
    // Exit when stdin closes (the parent process died or closed the pipe).
    let watcher = Thread {
        while true {
            let d = FileHandle.standardInput.availableData
            if d.isEmpty { exit(0) }
        }
    }
    watcher.start()
    let c = Collector(intervalSec: interval)
    Thread.sleep(forTimeInterval: 0.3)
    var next = nowSeconds()
    while true {
        emit(jsonLine(c.collect(), pretty: false))
        next += interval
        let wait = next - nowSeconds()
        if wait > 0 { Thread.sleep(forTimeInterval: wait) } else { next = nowSeconds() }
    }

default:
    usage()
}
