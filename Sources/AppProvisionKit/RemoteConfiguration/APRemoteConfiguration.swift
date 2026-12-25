import Foundation

/// A typed remote configuration key. String literals convert automatically:
/// `await manager.provision.remoteConfiguration.integer("refresh.interval", default: 60)`.
public struct APConfigurationKey: RawRepresentable, Hashable, Sendable, Codable, ExpressibleByStringLiteral, CustomStringConvertible {
    public let rawValue: String

    public init(rawValue: String) { self.rawValue = rawValue }
    public init(_ rawValue: String) { self.rawValue = rawValue }
    public init(stringLiteral value: String) { self.rawValue = value }

    public var description: String { rawValue }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        rawValue = try container.decode(String.self)
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

/// A typed remote configuration value. Values are data only: the SDK never
/// downloads or executes Swift, JavaScript, or native binaries through remote
/// configuration.
public enum APConfigurationValue: Codable, Sendable, Equatable {
    case boolean(Bool)
    case integer(Int)
    case double(Double)
    case string(String)
    case array([APJSONValue])
    case dictionary([String: APJSONValue])
    case url(URL)
    case json(APJSONValue)

    public init(from decoder: Decoder) throws {
        self = .json(try APJSONValue(from: decoder))
    }

    public func encode(to encoder: Encoder) throws {
        try jsonValue.encode(to: encoder)
    }

    /// The raw JSON representation.
    public var jsonValue: APJSONValue {
        switch self {
        case .boolean(let value): return .bool(value)
        case .integer(let value): return .int(value)
        case .double(let value): return .double(value)
        case .string(let value): return .string(value)
        case .array(let value): return .array(value)
        case .dictionary(let value): return .object(value)
        case .url(let value): return .string(value.absoluteString)
        case .json(let value): return value
        }
    }
}

/// The schema types supported by remote configuration.
public enum APConfigurationValueType: String, Codable, Sendable, CaseIterable {
    case boolean
    case integer
    case number
    case string
    case url
    case array
    case dictionary
    case json
}

/// A single schema entry for a remote configuration key.
public struct APConfigurationSchemaEntry: Codable, Sendable, Equatable {
    public let key: String
    public let type: APConfigurationValueType
    public let description: String?
    public let required: Bool
    public let defaultValue: APJSONValue?
    public let enumValues: [String]?
    public let minimum: Double?
    public let maximum: Double?
    public let maxLength: Int?

    public init(key: String, type: APConfigurationValueType, description: String? = nil, required: Bool = false, defaultValue: APJSONValue? = nil, enumValues: [String]? = nil, minimum: Double? = nil, maximum: Double? = nil, maxLength: Int? = nil) {
        self.key = key
        self.type = type
        self.description = description
        self.required = required
        self.defaultValue = defaultValue
        self.enumValues = enumValues
        self.minimum = minimum
        self.maximum = maximum
        self.maxLength = maxLength
    }

    private enum CodingKeys: String, CodingKey {
        case key, type, description, required, defaultValue, enumValues, minimum, maximum, maxLength
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        key = try container.decode(String.self, forKey: .key)
        type = try container.decode(APConfigurationValueType.self, forKey: .type)
        description = try container.decodeIfPresent(String.self, forKey: .description)
        required = try container.decodeIfPresent(Bool.self, forKey: .required) ?? false
        defaultValue = try container.decodeIfPresent(APJSONValue.self, forKey: .defaultValue)
        enumValues = try container.decodeIfPresent([String].self, forKey: .enumValues)
        minimum = try container.decodeIfPresent(Double.self, forKey: .minimum)
        maximum = try container.decodeIfPresent(Double.self, forKey: .maximum)
        maxLength = try container.decodeIfPresent(Int.self, forKey: .maxLength)
    }
}

/// A validation error for remote configuration.
public struct APConfigurationValidationIssue: Codable, Sendable, Equatable {
    public let key: String
    public let message: String

    public init(key: String, message: String) {
        self.key = key
        self.message = message
    }
}

/// The result of schema validation.
public struct APConfigurationValidationResult: Codable, Sendable, Equatable {
    public let valid: Bool
    public let errors: [APConfigurationValidationIssue]

    public init(valid: Bool, errors: [APConfigurationValidationIssue]) {
        self.valid = valid
        self.errors = errors
    }
}

/// A targeted override for remote configuration values.
public struct APConfigurationTargetedOverride: Codable, Sendable, Equatable {
    public let id: String
    public let description: String?
    public let priority: Int
    public let conditions: APFeatureTargetingRules
    public let values: [String: APJSONValue]

    public init(id: String, description: String? = nil, priority: Int = 0, conditions: APFeatureTargetingRules = APFeatureTargetingRules(), values: [String: APJSONValue]) {
        self.id = id
        self.description = description
        self.priority = priority
        self.conditions = conditions
        self.values = values
    }
}

/// A remote configuration schema.
public struct APConfigurationSchema: Codable, Sendable, Equatable {
    public let entries: [APConfigurationSchemaEntry]

    public init(entries: [APConfigurationSchemaEntry] = []) {
        self.entries = entries
    }

    /// Validates values and targeted overrides against this schema.
    public func validate(values: [String: APJSONValue], overrides: [APConfigurationTargetedOverride] = []) -> APConfigurationValidationResult {
        APConfigurationValidator.validate(values: values, schema: entries, overrides: overrides)
    }

    /// The schema entry for a key, when defined.
    public subscript(key: APConfigurationKey) -> APConfigurationSchemaEntry? {
        entries.first { $0.key == key.rawValue }
    }
}

/// The evaluated configuration values from a snapshot or publication revision.
public struct APConfigurationSnapshot: Codable, Sendable, Equatable {
    public let revision: Int?
    public let values: [String: APJSONValue]

    public init(revision: Int? = nil, values: [String: APJSONValue] = [:]) {
        self.revision = revision
        self.values = values
    }

    /// The raw value for a key.
    public subscript(key: APConfigurationKey) -> APJSONValue? {
        values[key.rawValue]
    }

    /// True when the snapshot defines the key.
    public func contains(_ key: APConfigurationKey) -> Bool {
        values[key.rawValue] != nil
    }
}

/// A typed convenience wrapper around a configuration snapshot.
public struct APRemoteConfiguration: Sendable, Equatable {
    public let snapshot: APConfigurationSnapshot

    public init(snapshot: APConfigurationSnapshot) {
        self.snapshot = snapshot
    }

    /// The published configuration revision, when known.
    public var revision: Int? { snapshot.revision }

    /// All raw values.
    public var values: [String: APJSONValue] { snapshot.values }

    public func contains(_ key: APConfigurationKey) -> Bool { snapshot.contains(key) }

    public func integer(_ key: APConfigurationKey, default defaultValue: Int = 0) -> Int {
        snapshot[key]?.intValue ?? defaultValue
    }

    public func double(_ key: APConfigurationKey, default defaultValue: Double = 0) -> Double {
        snapshot[key]?.doubleValue ?? defaultValue
    }

    public func boolean(_ key: APConfigurationKey, default defaultValue: Bool = false) -> Bool {
        snapshot[key]?.boolValue ?? defaultValue
    }

    public func string(_ key: APConfigurationKey, default defaultValue: String = "") -> String {
        snapshot[key]?.stringValue ?? defaultValue
    }

    public func array(_ key: APConfigurationKey, default defaultValue: [APJSONValue] = []) -> [APJSONValue] {
        snapshot[key]?.arrayValue ?? defaultValue
    }

    public func dictionary(_ key: APConfigurationKey, default defaultValue: [String: APJSONValue] = [:]) -> [String: APJSONValue] {
        snapshot[key]?.objectValue ?? defaultValue
    }

    /// Returns a URL for a configuration value. Only http and https URLs are accepted.
    public func url(_ key: APConfigurationKey, default defaultURL: URL? = nil) -> URL? {
        guard let raw = snapshot[key]?.stringValue, let url = URL(string: raw), let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else {
            return defaultURL
        }
        return url
    }

    /// Decodes the value for a key into a developer-defined `Decodable` model.
    public func decode<T: Decodable & Sendable>(_ key: APConfigurationKey, as type: T.Type, default defaultValue: T) -> T {
        guard let value = snapshot[key], let decoded = try? value.decoded(T.self) else { return defaultValue }
        return decoded
    }
}

/// A change notification between two evaluated configuration revisions.
public struct APConfigurationUpdate: Codable, Sendable, Equatable {
    public let revision: Int?
    public let previousRevision: Int?
    public let changedKeys: [String]
    public let publishedAt: Date?

    public init(revision: Int?, previousRevision: Int?, changedKeys: [String], publishedAt: Date? = nil) {
        self.revision = revision
        self.previousRevision = previousRevision
        self.changedKeys = changedKeys
        self.publishedAt = publishedAt
    }

    /// True when no keys changed.
    public var isEmpty: Bool { changedKeys.isEmpty }
}

/// Validates remote configuration values and SDK configuration objects.
///
/// Remote configuration must operate on predefined application functionality:
/// keys that look like credentials or secrets, and private key blocks, are rejected.
public struct APConfigurationValidator: Sendable {
    private static let forbiddenKeyPattern = "(^|[._-])(secret|password|passwd|private[_-]?key|signing[_-]?key|api[_-]?key|admin[_-]?token|access[_-]?token|credential|credentials|authorization)([._-]|$)"
    private static let privateKeyBlockPattern = "-----BEGIN [A-Z ]*PRIVATE KEY-----"

    public init() {}

    /// True when a key name looks like a credential or secret.
    public static func isForbiddenKey(_ key: String) -> Bool {
        key.range(of: forbiddenKeyPattern, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// Validates a single value against a schema entry. Returns an error message, or nil when valid.
    public static func validate(value: APJSONValue, for entry: APConfigurationSchemaEntry) -> String? {
        let typeError: String?
        switch entry.type {
        case .boolean:
            typeError = value.boolValue != nil ? nil : "must be a boolean"
        case .integer:
            switch value {
            case .int:
                typeError = nil
            case .double(let number) where number.isFinite && number == number.rounded() && abs(number) <= Double(Int.max):
                typeError = nil
            default:
                typeError = "must be an integer"
            }
        case .number:
            typeError = value.doubleValue != nil ? nil : "must be a finite number"
        case .string:
            typeError = value.stringValue != nil ? nil : "must be a string"
        case .url:
            if let string = value.stringValue {
                if let url = URL(string: string), let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" {
                    typeError = nil
                } else {
                    typeError = "must be a valid http or https URL"
                }
            } else {
                typeError = "must be a URL string"
            }
        case .array:
            typeError = value.arrayValue != nil ? nil : "must be an array"
        case .dictionary:
            typeError = value.objectValue != nil ? nil : "must be an object"
        case .json:
            typeError = nil
        }
        if let typeError { return typeError }
        if let allowed = entry.enumValues, !allowed.isEmpty {
            guard let string = value.stringValue, allowed.contains(string) else { return "must be one of the allowed values" }
        }
        if let number = value.doubleValue {
            if let minimum = entry.minimum, number < minimum { return "must be at least \(minimum)" }
            if let maximum = entry.maximum, number > maximum { return "must be at most \(maximum)" }
        }
        if let string = value.stringValue {
            if let maxLength = entry.maxLength, string.count > maxLength { return "must be at most \(maxLength) characters" }
            if string.range(of: privateKeyBlockPattern, options: .regularExpression) != nil { return "must not contain private key material" }
        }
        return nil
    }

    /// Validates values and targeted overrides against schema entries. Mirrors the console validator.
    public static func validate(values: [String: APJSONValue], schema: [APConfigurationSchemaEntry], overrides: [APConfigurationTargetedOverride] = []) -> APConfigurationValidationResult {
        var issues: [APConfigurationValidationIssue] = []
        var schemaByKey: [String: APConfigurationSchemaEntry] = [:]
        for entry in schema {
            if schemaByKey[entry.key] != nil {
                issues.append(.init(key: entry.key, message: "schema defines this key more than once"))
                continue
            }
            if isForbiddenKey(entry.key) {
                issues.append(.init(key: entry.key, message: "remote configuration must not distribute credentials or secrets"))
            }
            schemaByKey[entry.key] = entry
        }
        func check(_ key: String, _ value: APJSONValue, _ label: String) {
            if isForbiddenKey(key) {
                issues.append(.init(key: key, message: "\(label) must not store credentials or secrets"))
                return
            }
            if let string = value.stringValue, string.range(of: privateKeyBlockPattern, options: .regularExpression) != nil {
                issues.append(.init(key: key, message: "\(label) must not contain private key material"))
                return
            }
            guard let entry = schemaByKey[key] else {
                issues.append(.init(key: key, message: "\(label) has no schema definition"))
                return
            }
            if let error = validate(value: value, for: entry) {
                issues.append(.init(key: key, message: "\(label) \(error)"))
            }
        }
        for (key, value) in values.sorted(by: { $0.key < $1.key }) { check(key, value, "value") }
        for entry in schema where entry.required {
            if values[entry.key] == nil && entry.defaultValue == nil {
                issues.append(.init(key: entry.key, message: "required value is missing"))
            }
        }
        for override in overrides {
            for (key, value) in override.values.sorted(by: { $0.key < $1.key }) {
                check(key, value, "override \(override.id)")
            }
        }
        return APConfigurationValidationResult(valid: issues.isEmpty, errors: issues)
    }

    /// Validates an SDK configuration without throwing. Secrets are never included in issues.
    public static func validateSDKConfiguration(_ configuration: APConfiguration) -> APDiagnosticCheck {
        do {
            try configuration.validate()
            return APDiagnosticCheck(id: "sdk.configuration", title: "SDK configuration", status: .pass, detail: "The SDK configuration is valid for \(configuration.environment.rawValue).", category: "configuration")
        } catch {
            let message = (error as? APConfigurationError)?.description ?? "The SDK configuration is invalid."
            return APDiagnosticCheck(id: "sdk.configuration", title: "SDK configuration", status: .fail, detail: APRedaction.redact(message), category: "configuration")
        }
    }
}

/// Holds the verified remote configuration from the latest snapshot.
///
/// Values are cached locally for cheap reads and refresh when
/// `APProvisionManager` fetches and verifies a new snapshot. Attempting to
/// decode with the wrong type returns the caller default. Remote configuration
/// is never executable code and must not distribute credentials.
public actor APRemoteConfigurationManager {
    private var snapshot = APConfigurationSnapshot()
    private var authorizedSnapshot: APConfigurationSnapshot?
    private var previousValues: [String: APJSONValue]?
    private var previousRevision: Int?
    private var lastUpdate: APConfigurationUpdate?
    private let clock: any APClock

    public init(clock: any APClock = APSystemClock()) {
        self.clock = clock
    }

    func apply(_ snapshot: APApplicationSnapshot) {
        let nextAuthorized = snapshot.authorized?.configuration
        let next = nextAuthorized ?? snapshot.publicState.configuration
        let before = authorizedSnapshot ?? self.snapshot
        var changed: [String] = []
        let keys = Set(before.values.keys).union(next.values.keys)
        for key in keys.sorted() where before.values[key] != next.values[key] {
            changed.append(key)
        }
        if before.revision != next.revision || !changed.isEmpty {
            lastUpdate = APConfigurationUpdate(revision: next.revision, previousRevision: before.revision, changedKeys: changed, publishedAt: clock.now())
        }
        self.snapshot = snapshot.publicState.configuration
        self.authorizedSnapshot = nextAuthorized
        self.previousValues = before.values
        self.previousRevision = before.revision
    }

    /// The current evaluated configuration snapshot (authorized values when available).
    public var current: APConfigurationSnapshot {
        authorizedSnapshot ?? snapshot
    }

    /// The typed configuration wrapper around the current snapshot.
    public var configuration: APRemoteConfiguration {
        APRemoteConfiguration(snapshot: current)
    }

    /// The latest detected revision or value change, when one occurred.
    public var latestUpdate: APConfigurationUpdate? { lastUpdate }

    /// The current revision number, when published.
    public var revision: Int? { current.revision }

    /// Asynchronously re-evaluates the cached snapshot and returns any change since the last refresh.
    @discardableResult
    public func refresh() -> APConfigurationUpdate? {
        if previousValues != nil || previousRevision != nil {
            return lastUpdate
        }
        return nil
    }

    /// True when the current snapshot contains a value for the key.
    public func contains(_ key: APConfigurationKey) -> Bool {
        current[key] != nil
    }

    /// The raw JSON value for a key.
    public func rawValue(_ key: APConfigurationKey) -> APJSONValue? {
        current[key]
    }

    public func integer(_ key: APConfigurationKey, default defaultValue: Int = 0) -> Int {
        configuration.integer(key, default: defaultValue)
    }

    public func double(_ key: APConfigurationKey, default defaultValue: Double = 0) -> Double {
        configuration.double(key, default: defaultValue)
    }

    public func boolean(_ key: APConfigurationKey, default defaultValue: Bool = false) -> Bool {
        configuration.boolean(key, default: defaultValue)
    }

    public func string(_ key: APConfigurationKey, default defaultValue: String = "") -> String {
        configuration.string(key, default: defaultValue)
    }

    public func array(_ key: APConfigurationKey, default defaultValue: [APJSONValue] = []) -> [APJSONValue] {
        configuration.array(key, default: defaultValue)
    }

    public func dictionary(_ key: APConfigurationKey, default defaultValue: [String: APJSONValue] = [:]) -> [String: APJSONValue] {
        configuration.dictionary(key, default: defaultValue)
    }

    public func url(_ key: APConfigurationKey, default defaultURL: URL? = nil) -> URL? {
        configuration.url(key, default: defaultURL)
    }

    /// Decodes the value for a key into a developer-defined `Codable` model, returning the default on failure.
    public func decode<T: Decodable & Sendable>(_ key: APConfigurationKey, as type: T.Type, default defaultValue: T) -> T {
        configuration.decode(key, as: type, default: defaultValue)
    }

    /// Validates values against a schema using `APConfigurationValidator`.
    public func validate(values: [String: APJSONValue], schema: APConfigurationSchema, overrides: [APConfigurationTargetedOverride] = []) -> APConfigurationValidationResult {
        schema.validate(values: values, overrides: overrides)
    }
}
