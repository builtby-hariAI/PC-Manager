// Built by Hari - MIT License
import Foundation

/// Parser for a typed peer address: "host", "host:port" or "[ipv6]:port" (portable, no sockets).
public enum NearbyAddress {
    /// Throws NearbyError.invalidAddress when the host is empty or the port is not a number in 1...65535.
    /// No port means the default port. A bare IPv6 address (more than one colon, no brackets) is taken as a host.
    public static func parse(_ text: String) throws -> (host: String, port: Int) {
        let s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let bad = NearbyError.invalidAddress(text)
        var host = s, portText: Substring? = nil
        if s.hasPrefix("[") {
            guard let close = s.firstIndex(of: "]") else { throw bad }
            host = String(s[s.index(after: s.startIndex)..<close])
            let after = s[s.index(after: close)...]
            if !after.isEmpty {
                guard after.hasPrefix(":") else { throw bad }
                portText = after.dropFirst()
            }
        } else if s.filter({ $0 == ":" }).count == 1, let colon = s.firstIndex(of: ":") {
            host = String(s[..<colon])
            portText = s[s.index(after: colon)...]
        }
        guard !host.isEmpty, !host.contains(where: { $0.isWhitespace }) else { throw bad }
        guard let portText else { return (host, NearbyProto.defaultPort) }
        guard !portText.isEmpty, portText.utf8.allSatisfy({ $0 >= 48 && $0 <= 57 }), let port = Int(portText), (1...65535).contains(port) else { throw bad }
        return (host, port)
    }
}
