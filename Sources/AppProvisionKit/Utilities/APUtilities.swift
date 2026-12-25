import Foundation
import Security

/// Redacts sensitive values before they reach logs or diagnostic events.
public enum APRedaction {
    /// Masks an access code, keeping only a short prefix hint.
    public static func codeHint(_ code: String) -> String {
        let trimmed = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count > 4 else { return "****" }
        return String(trimmed.prefix(2)) + "••••" + String(trimmed.suffix(1))
    }

    /// Removes JWS-like tokens and long base64/hex secrets from a log message.
    public static func redact(_ message: String) -> String {
        var result = message
        // JWS compact tokens: three base64url segments separated by dots.
        result = result.replacingOccurrences(
            of: #"[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"#,
            with: "[redacted-token]",
            options: .regularExpression
        )
        // Authorization-like key/value pairs.
        result = result.replacingOccurrences(
            of: #"(?i)(authorization|token|password|secret|code)\s*[:=]\s*\S+"#,
            with: "$1=[redacted]",
            options: .regularExpression
        )
        return result
    }
}

/// Creates cryptographically secure random identifiers without external dependencies.
public enum APSecureRandom {
    /// Returns a random UUID string in uppercase form.
    public static func uuidString() -> String {
        var bytes = [UInt8](repeating: 0, count: 16)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        if status != errSecSuccess {
            // UUID v4 is also generated from the system CSPRNG.
            return UUID().uuidString.uppercased()
        }
        // Set RFC 4122 version and variant bits.
        bytes[6] = (bytes[6] & 0x0F) | 0x40
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        let hex = bytes.map { String(format: "%02X", $0) }.joined()
        let a = hex.prefix(8)
        let b = hex.dropFirst(8).prefix(4)
        let c = hex.dropFirst(12).prefix(4)
        let d = hex.dropFirst(16).prefix(4)
        let e = hex.dropFirst(20).prefix(12)
        return "\(a)-\(b)-\(c)-\(d)-\(e)"
    }
}

/// Base64URL helpers used by the compact JWS format.
public enum APBase64URL {
    public static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func decode(_ string: String) -> Data? {
        var value = string
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let remainder = value.count % 4
        if remainder > 0 {
            value += String(repeating: "=", count: 4 - remainder)
        }
        return Data(base64Encoded: value)
    }
}

/// ISO-8601 date coding that accepts timestamps with or without fractional seconds.
public enum APDateCoding {
    public static func parse(_ string: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: string) { return date }
        let standard = ISO8601DateFormatter()
        standard.formatOptions = [.withInternetDateTime]
        return standard.date(from: string)
    }

    public static func string(from date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }
}

/// Shared JSON coder configuration for API payloads and tokens.
public enum APJSON {
    public static var decoder: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            if let string = try? container.decode(String.self) {
                if let date = APDateCoding.parse(string) { return date }
                throw DecodingError.dataCorruptedError(
                    in: container,
                    debugDescription: "Expected an ISO-8601 date"
                )
            }
            if let seconds = try? container.decode(Double.self) {
                return Date(timeIntervalSince1970: seconds)
            }
            throw DecodingError.dataCorruptedError(
                in: container,
                debugDescription: "Expected an ISO-8601 date or epoch seconds"
            )
        }
        return decoder
    }

    public static var encoder: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(APDateCoding.string(from: date))
        }
        encoder.outputFormatting = [.sortedKeys]
        return encoder
    }
}

/// A small sendable clock abstraction used for deterministic tests.
public protocol APClock: Sendable {
    func now() -> Date
}

/// A clock that reads the system wall clock.
public struct APSystemClock: APClock {
    public init() {}
    public func now() -> Date { Date() }
}

/// A closure-based clock, useful for tests and dependency injection.
public struct APClosureClock: APClock {
    private let closure: @Sendable () -> Date
    public init(_ closure: @escaping @Sendable () -> Date) { self.closure = closure }
    public func now() -> Date { closure() }
}
