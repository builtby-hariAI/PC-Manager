// Built by Hari - MIT License
// Platform-independent JSON encoding for schema-1 snapshots (PC-Manager docs/MAC.md section 3).

import Foundation

public func jsonLine(_ obj: [String: Any], pretty: Bool) -> String {
    var opts: JSONSerialization.WritingOptions = [.sortedKeys]
    if pretty { opts.insert(.prettyPrinted) }
    guard JSONSerialization.isValidJSONObject(obj),
          let data = try? JSONSerialization.data(withJSONObject: obj, options: opts),
          let s = String(data: data, encoding: .utf8) else {
        return "{\"schema\":1,\"platform\":\"darwin\",\"error\":\"json_encode_failed\"}"
    }
    return s
}
