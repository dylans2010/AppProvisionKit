import Foundation

/// A type-safe JSON value used by remote configuration, feature flags, and
/// snapshot payloads. Values are inert data: the SDK never executes code or
/// interprets strings as executable instructions.
public enum APJSONValue: Codable, Sendable, Equatable {
    case null
    case bool(Bool)
    case int(Int)
    case double(Double)
    case string(String)
    case array([APJSONValue])
    case object([String: APJSONValue])

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
            return
        }
        if let value = try? container.decode(Bool.self) {
            self = .bool(value)
            return
        }
        if let value = try? container.decode(Int.self) {
            self = .int(value)
            return
        }
        if let value = try? container.decode(Double.self) {
            self = .double(value)
            return
        }
        if let value = try? container.decode(String.self) {
            self = .string(value)
            return
        }
        if let value = try? container.decode([APJSONValue].self) {
            self = .array(value)
            return
        }
        if let value = try? container.decode([String: APJSONValue].self) {
            self = .object(value)
            return
        }
        throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value.")
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .int(let value): try container.encode(value)
        case .double(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }

    /// The value as a Boolean, when it is one.
    public var boolValue: Bool? {
        if case .bool(let value) = self { return value }
        return nil
    }

    /// The value as an integer, when it is one (or an integral double).
    public var intValue: Int? {
        switch self {
        case .int(let value): return value
        case .double(let value):
            guard value.isFinite, value == value.rounded(), abs(value) <= Double(Int.max) else { return nil }
            return Int(value)
        default: return nil
        }
    }

    /// The value as a Double, when it is a number.
    public var doubleValue: Double? {
        switch self {
        case .double(let value): return value
        case .int(let value): return Double(value)
        default: return nil
        }
    }

    /// The value as a String, when it is one.
    public var stringValue: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    /// The value as an array, when it is one.
    public var arrayValue: [APJSONValue]? {
        if case .array(let value) = self { return value }
        return nil
    }

    /// The value as an object, when it is one.
    public var objectValue: [String: APJSONValue]? {
        if case .object(let value) = self { return value }
        return nil
    }

    /// True when the value is `null`.
    public var isNull: Bool {
        if case .null = self { return true }
        return false
    }

    /// Decodes the value into a developer-defined `Decodable` model.
    ///
    /// Decoding never executes code; it only maps data to the requested type.
    public func decoded<T: Decodable>(_ type: T.Type, decoder: JSONDecoder = APJSON.decoder) throws -> T {
        let data = try JSONEncoder().encode(self)
        return try decoder.decode(T.self, from: data)
    }

    /// Converts a `Decodable` value into a JSON value.
    public static func from<T: Encodable>(_ value: T, encoder: JSONEncoder = APJSON.encoder) throws -> APJSONValue {
        let data = try encoder.encode(value)
        return try JSONDecoder().decode(APJSONValue.self, from: data)
    }
}

extension APJSONValue: ExpressibleByStringLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral, ExpressibleByFloatLiteral, ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral, ExpressibleByNilLiteral {
    public init(stringLiteral value: String) { self = .string(value) }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(integerLiteral value: Int) { self = .int(value) }
    public init(floatLiteral value: Double) { self = .double(value) }
    public init(arrayLiteral elements: APJSONValue...) { self = .array(elements) }
    public init(dictionaryLiteral elements: (String, APJSONValue)...) {
        var object: [String: APJSONValue] = [:]
        for (key, value) in elements { object[key] = value }
        self = .object(object)
    }
    public init(nilLiteral: ()) { self = .null }
}
