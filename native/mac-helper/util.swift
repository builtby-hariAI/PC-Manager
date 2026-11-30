// Built by Hari - MIT License
// Small shared helpers for pcm-mac-helper (written fresh).

import Foundation
import IOKit

func smcLog(_ s: String) {
    if let d = (s + "\n").data(using: .utf8) { FileHandle.standardError.write(d) }
}

/// JSON-safe number: rounds to 1 decimal, NaN/inf/nil become null.
func num(_ v: Double?, _ digits: Double = 10) -> Any {
    guard let v = v, v.isFinite else { return NSNull() }
    return (v * digits).rounded() / digits
}

func int(_ v: Int?) -> Any {
    guard let v = v else { return NSNull() }
    return v
}

func bool(_ v: Bool?) -> Any {
    guard let v = v else { return NSNull() }
    return v
}

func str(_ v: String?) -> Any {
    guard let v = v else { return NSNull() }
    return v
}

func sysctlInt(_ name: String) -> Int? {
    var size = 0
    guard sysctlbyname(name, nil, &size, nil, 0) == 0, size > 0, size <= 8 else { return nil }
    var v: Int64 = 0
    var s = size
    guard sysctlbyname(name, &v, &s, nil, 0) == 0 else { return nil }
    if size == 4 { return Int(Int32(truncatingIfNeeded: v)) }
    return Int(v)
}

func sysctlString(_ name: String) -> String? {
    var size = 0
    guard sysctlbyname(name, nil, &size, nil, 0) == 0, size > 0 else { return nil }
    var buf = [CChar](repeating: 0, count: size)
    guard sysctlbyname(name, &buf, &size, nil, 0) == 0 else { return nil }
    return String(cString: buf)
}

func monotonicSeconds() -> Double {
    return Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000_000
}

func ioProperties(_ entry: io_registry_entry_t) -> [String: Any]? {
    var props: Unmanaged<CFMutableDictionary>? = nil
    guard IORegistryEntryCreateCFProperties(entry, &props, kCFAllocatorDefault, 0) == KERN_SUCCESS,
          let dict = props?.takeRetainedValue() else { return nil }
    return (dict as AnyObject) as? [String: Any]
}

#if arch(arm64)
let isAppleSilicon = true
let archName = "arm64"
#else
let isAppleSilicon = false
let archName = "x86_64"
#endif
