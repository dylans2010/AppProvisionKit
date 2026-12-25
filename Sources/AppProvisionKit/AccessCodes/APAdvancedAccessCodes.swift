import Foundation
#if canImport(CoreImage) && canImport(CoreGraphics)
import CoreImage
import CoreGraphics
#if canImport(CoreImage.CIFilterBuiltins)
import CoreImage.CIFilterBuiltins
#endif
#endif

/// Generator options for an access-code template. Field names and defaults match
/// the console generator; the plaintext code is always generated on the server.
public struct APCodeGeneratorOptions: Codable, Sendable, Equatable {
    public let prefix: String
    public let suffix: String
    public let randomLength: Int
    public let uppercase: Bool
    public let lowercase: Bool
    public let numbers: Bool
    public let symbols: Bool
    public let customAlphabet: String
    public let separator: String
    public let groupSize: Int
    public let caseSensitive: Bool
    public let excludeAmbiguous: Bool

    public init(prefix: String = "APP", suffix: String = "", randomLength: Int = 12, uppercase: Bool = true, lowercase: Bool = false, numbers: Bool = true, symbols: Bool = false, customAlphabet: String = "", separator: String = "-", groupSize: Int = 4, caseSensitive: Bool = false, excludeAmbiguous: Bool = true) {
        self.prefix = prefix
        self.suffix = suffix
        self.randomLength = randomLength
        self.uppercase = uppercase
        self.lowercase = lowercase
        self.numbers = numbers
        self.symbols = symbols
        self.customAlphabet = customAlphabet
        self.separator = separator
        self.groupSize = groupSize
        self.caseSensitive = caseSensitive
        self.excludeAmbiguous = excludeAmbiguous
    }

    /// Validation messages for the generator options.
    public func validationErrors() -> [String] {
        var errors: [String] = []
        if prefix.count > 32 || suffix.count > 32 { errors.append("prefix and suffix must be at most 32 characters.") }
        if randomLength < 6 || randomLength > 64 { errors.append("randomLength must be between 6 and 64.") }
        if groupSize < 0 || groupSize > 16 { errors.append("groupSize must be between 0 and 16.") }
        if separator.count > 2 { errors.append("separator must be at most 2 characters.") }
        if !customAlphabet.isEmpty {
            if customAlphabet.count < 4 || customAlphabet.count > 128 { errors.append("customAlphabet must be between 4 and 128 characters.") }
        } else if !uppercase && !lowercase && !numbers && !symbols {
            errors.append("At least one alphabet group must be enabled.")
        }
        return errors
    }
}

/// A reusable code-generation template. Stored in the console; the SDK models
/// it for validation and documentation of code configuration.
public struct APCodeTemplate: Codable, Sendable, Equatable, Identifiable {
    public let id: String?
    public let name: String
    public let description: String?
    public let generator: APCodeGeneratorOptions
    public let expiresInSeconds: Int?
    public let authorizationDurationSeconds: Int?
    public let capabilityGrants: [String]
    public let capabilityDenies: [String]
    public let profileIds: [String]
    public let groupIds: [String]
    public let deviceBindingRequired: Bool?

    public init(
        id: String? = nil,
        name: String,
        description: String? = nil,
        generator: APCodeGeneratorOptions = APCodeGeneratorOptions(),
        expiresInSeconds: Int? = nil,
        authorizationDurationSeconds: Int? = nil,
        capabilityGrants: [String] = [],
        capabilityDenies: [String] = [],
        profileIds: [String] = [],
        groupIds: [String] = [],
        deviceBindingRequired: Bool? = nil
    ) {
        self.id = id
        self.name = name
        self.description = description
        self.generator = generator
        self.expiresInSeconds = expiresInSeconds
        self.authorizationDurationSeconds = authorizationDurationSeconds
        self.capabilityGrants = capabilityGrants
        self.capabilityDenies = capabilityDenies
        self.profileIds = profileIds
        self.groupIds = groupIds
        self.deviceBindingRequired = deviceBindingRequired
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, description, generator, expiresInSeconds, authorizationDurationSeconds, capabilityGrants, capabilityDenies, profileIds, groupIds, deviceBindingRequired
    }

    /// Console template records nest expiration as `expirationPolicy.expiresInSeconds`.
    private struct ExpirationPolicy: Decodable { let expiresInSeconds: Int? }
    private enum ExtraKeys: String, CodingKey { case expirationPolicy }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let extra = try decoder.container(keyedBy: ExtraKeys.self)
        id = try container.decodeIfPresent(String.self, forKey: .id)
        name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
        description = try container.decodeIfPresent(String.self, forKey: .description)
        generator = try container.decodeIfPresent(APCodeGeneratorOptions.self, forKey: .generator) ?? APCodeGeneratorOptions()
        let direct = try container.decodeIfPresent(Int.self, forKey: .expiresInSeconds)
        let nested = try extra.decodeIfPresent(ExpirationPolicy.self, forKey: .expirationPolicy)
        expiresInSeconds = direct ?? nested?.expiresInSeconds
        authorizationDurationSeconds = try container.decodeIfPresent(Int.self, forKey: .authorizationDurationSeconds)
        capabilityGrants = try container.decodeIfPresent([String].self, forKey: .capabilityGrants) ?? []
        capabilityDenies = try container.decodeIfPresent([String].self, forKey: .capabilityDenies) ?? []
        profileIds = try container.decodeIfPresent([String].self, forKey: .profileIds) ?? []
        groupIds = try container.decodeIfPresent([String].self, forKey: .groupIds) ?? []
        deviceBindingRequired = try container.decodeIfPresent(Bool.self, forKey: .deviceBindingRequired)
    }

    /// Validation messages for the template.
    public func validationErrors() -> [String] {
        var errors: [String] = []
        if name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || name.count > 100 { errors.append("Template names must be 1-100 characters.") }
        errors.append(contentsOf: generator.validationErrors())
        if let expiresInSeconds, expiresInSeconds <= 0 { errors.append("expiresInSeconds must be positive.") }
        if let authorizationDurationSeconds, authorizationDurationSeconds < 60 { errors.append("authorizationDurationSeconds must be at least 60 seconds.") }
        if capabilityGrants.count > 100 || capabilityDenies.count > 100 || profileIds.count > 50 || groupIds.count > 50 { errors.append("Too many capability, profile, or group references.") }
        let denied = Set(capabilityDenies)
        if capabilityGrants.contains(where: { denied.contains($0) }) { errors.append("A capability cannot be both granted and denied by the same template; explicit denies always win.") }
        return errors
    }
}

/// The lifecycle status of a code campaign.
public enum APCodeCampaignStatus: String, Codable, Sendable {
    case draft
    case active
    case disabled
    case expired
    case revoked
}

/// A code campaign grouping access codes (beta invitations, launch events, and so on).
public struct APCodeCampaign: Codable, Sendable, Equatable, Identifiable {
    public let id: String?
    public let name: String
    public let description: String?
    public let status: APCodeCampaignStatus
    public let activationAt: Date?
    public let expiresAt: Date?
    public let capabilityGrants: [String]
    public let profileIds: [String]
    public let groupIds: [String]
    public let metadata: [String: String]?

    public init(id: String? = nil, name: String, description: String? = nil, status: APCodeCampaignStatus = .draft, activationAt: Date? = nil, expiresAt: Date? = nil, capabilityGrants: [String] = [], profileIds: [String] = [], groupIds: [String] = [], metadata: [String: String]? = nil) {
        self.id = id
        self.name = name
        self.description = description
        self.status = status
        self.activationAt = activationAt
        self.expiresAt = expiresAt
        self.capabilityGrants = capabilityGrants
        self.profileIds = profileIds
        self.groupIds = groupIds
        self.metadata = metadata
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, description, status, activationAt, expiresAt, capabilityGrants, profileIds, groupIds, metadata
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decodeIfPresent(String.self, forKey: .id)
        name = try container.decodeIfPresent(String.self, forKey: .name) ?? ""
        description = try container.decodeIfPresent(String.self, forKey: .description)
        status = try container.decodeIfPresent(APCodeCampaignStatus.self, forKey: .status) ?? .draft
        activationAt = try container.decodeIfPresent(Date.self, forKey: .activationAt)
        expiresAt = try container.decodeIfPresent(Date.self, forKey: .expiresAt)
        capabilityGrants = try container.decodeIfPresent([String].self, forKey: .capabilityGrants) ?? []
        profileIds = try container.decodeIfPresent([String].self, forKey: .profileIds) ?? []
        groupIds = try container.decodeIfPresent([String].self, forKey: .groupIds) ?? []
        if let stringMetadata = try? container.decodeIfPresent([String: String].self, forKey: .metadata) {
            metadata = stringMetadata
        } else {
            metadata = nil
        }
    }

    /// True when the campaign is active at the given time and not expired.
    public func isActive(at now: Date) -> Bool {
        guard status == .active else { return false }
        if let activationAt, activationAt > now { return false }
        if let expiresAt, expiresAt <= now { return false }
        return true
    }
}

/// The explicit application and environment scope of a universal access code.
///
/// A universal code authorizes only the applications and environments listed
/// here. A code created for one application never authorizes unrelated
/// applications implicitly, and each resulting authorization stays bound to
/// its application and environment.
public struct APCodeScope: Codable, Sendable, Equatable {
    public let applicationIds: [String]
    public let environments: [APEnvironment]

    public init(applicationIds: [String], environments: [APEnvironment]) {
        self.applicationIds = Array(Set(applicationIds)).sorted()
        self.environments = Array(Set(environments)).sorted { $0.rawValue < $1.rawValue }
    }

    /// True when the scope authorizes the specified application and environment.
    public func allows(applicationID: String, environment: APEnvironment) -> Bool {
        applicationIds.contains(applicationID) && environments.contains(environment)
    }
}

/// A dependency requirement that must be satisfied before a code can be redeemed.
public enum APCodeDependencyType: String, Codable, Sendable {
    case existingAuthorization = "existing_authorization"
    case existingCapability = "existing_capability"
    case existingGroup = "existing_group"
    case existingProfile = "existing_profile"
}

/// A server-validated code dependency. Dependencies require an existing authorization.
public struct APCodeDependency: Codable, Sendable, Equatable {
    public let type: APCodeDependencyType
    public let targetId: String?

    public init(type: APCodeDependencyType, targetId: String? = nil) {
        self.type = type
        self.targetId = targetId
    }
}

/// How an additional code changes an existing authorization.
public enum APCodeUpgradeMode: String, Codable, Sendable {
    /// Entitlements are unioned with the existing authorization.
    case additive
    /// Grants and profiles are replaced by the incoming code's entitlements.
    case replace
    /// The upgrade is rejected with `code_upgrade_rejected`.
    case reject
}

/// The entitlements a code grants, used for deterministic merge evaluation.
public struct APCodeEntitlements: Codable, Sendable, Equatable {
    public let capabilityGrants: [String]
    public let capabilityDenies: [String]
    public let profileIds: [String]
    public let groupIds: [String]

    public init(capabilityGrants: [String] = [], capabilityDenies: [String] = [], profileIds: [String] = [], groupIds: [String] = []) {
        self.capabilityGrants = Array(Set(capabilityGrants)).sorted()
        self.capabilityDenies = Array(Set(capabilityDenies)).sorted()
        self.profileIds = Array(Set(profileIds)).sorted()
        self.groupIds = Array(Set(groupIds)).sorted()
    }

    /// True when a capability is granted and not explicitly denied.
    public func allows(_ capability: APCapabilityID) -> Bool {
        capabilityGrants.contains(capability.rawValue) && !capabilityDenies.contains(capability.rawValue)
    }
}

/// Errors thrown when merging code entitlements.
public enum APCodeUpgradeError: Error, Sendable, Equatable, CustomStringConvertible {
    case rejected
    case invalidCombination(String)

    public var description: String {
        switch self {
        case .rejected: return "The code upgrade policy rejects upgrading an existing authorization."
        case .invalidCombination(let reason): return "Invalid code upgrade combination: \(reason)"
        }
    }
}

/// Merge and replacement behavior for redeeming a code on top of existing entitlements.
public struct APCodeUpgradePolicy: Codable, Sendable, Equatable {
    public let mode: APCodeUpgradeMode
    /// Optional profile list kept (or applied) when replacing entitlements.
    public let replaceProfileIds: [String]?

    public init(mode: APCodeUpgradeMode, replaceProfileIds: [String]? = nil) {
        self.mode = mode
        self.replaceProfileIds = replaceProfileIds
    }

    public static let additive = APCodeUpgradePolicy(mode: .additive)
    public static let reject = APCodeUpgradePolicy(mode: .reject)

    /// Deterministically merges incoming entitlements into existing entitlements.
    ///
    /// - `additive`: union of grants, denies, profiles, and groups.
    /// - `replace`: grants and profiles come from the incoming code; when `replaceProfileIds`
    ///   is non-empty those profiles are kept instead. Group memberships are unioned.
    /// - `reject`: throws `APCodeUpgradeError.rejected` when existing entitlements are present.
    /// Explicit denies are always unioned and always win over conflicting grants.
    public func merge(existing: APCodeEntitlements, incoming: APCodeEntitlements, isExistingAuthorization: Bool) throws -> APCodeEntitlements {
        switch mode {
        case .reject:
            if isExistingAuthorization { throw APCodeUpgradeError.rejected }
            return APCodeEntitlements(capabilityGrants: incoming.capabilityGrants, capabilityDenies: incoming.capabilityDenies, profileIds: incoming.profileIds, groupIds: incoming.groupIds)
        case .additive:
            return APCodeEntitlements(
                capabilityGrants: existing.capabilityGrants + incoming.capabilityGrants,
                capabilityDenies: existing.capabilityDenies + incoming.capabilityDenies,
                profileIds: existing.profileIds + incoming.profileIds,
                groupIds: existing.groupIds + incoming.groupIds
            )
        case .replace:
            let profiles: [String]
            if let replaceProfileIds, !replaceProfileIds.isEmpty {
                profiles = replaceProfileIds
            } else {
                profiles = incoming.profileIds
            }
            let denies = existing.capabilityDenies + incoming.capabilityDenies
            if incoming.capabilityGrants.contains(where: { denies.contains($0) }) {
                throw APCodeUpgradeError.invalidCombination("an incoming grant conflicts with an existing explicit deny")
            }
            return APCodeEntitlements(
                capabilityGrants: incoming.capabilityGrants,
                capabilityDenies: denies,
                profileIds: profiles,
                groupIds: existing.groupIds + incoming.groupIds
            )
        }
    }
}

/// Rotation settings for replacing a code with a newly generated code.
public struct APCodeRotationPolicy: Codable, Sendable, Equatable {
    /// When true the old code stops working immediately. When false it keeps
    /// working until `transitionPeriodSeconds` after rotation.
    public let immediate: Bool
    public let transitionPeriodSeconds: Int

    public init(immediate: Bool = true, transitionPeriodSeconds: Int = 0) {
        self.immediate = immediate
        self.transitionPeriodSeconds = max(0, transitionPeriodSeconds)
    }

    /// Validation messages for the rotation policy.
    public func validationErrors() -> [String] {
        var errors: [String] = []
        if !immediate && transitionPeriodSeconds <= 0 { errors.append("A non-immediate rotation requires a positive transition period.") }
        if transitionPeriodSeconds > 90 * 24 * 60 * 60 { errors.append("Transition periods must be at most 90 days.") }
        return errors
    }

    /// True when the replaced code is no longer usable at `now` after rotation at `rotatedAt`.
    public func isOldCodeDisabled(rotatedAt: Date, now: Date) -> Bool {
        if immediate { return true }
        return now >= rotatedAt.addingTimeInterval(TimeInterval(transitionPeriodSeconds))
    }
}

/// A description of the code, template, campaign, scope, and entitlements to assign to an installation.
public struct APCodeAssignment: Codable, Sendable, Equatable {
    public let campaignId: String?
    public let templateId: String?
    public let scope: APCodeScope?
    public let profileIds: [String]
    public let groupIds: [String]
    public let capabilityGrants: [String]
    public let capabilityDenies: [String]
    public let dependencies: [APCodeDependency]
    public let upgradePolicy: APCodeUpgradePolicy?
    public let rotationPolicy: APCodeRotationPolicy?

    public init(campaignId: String? = nil, templateId: String? = nil, scope: APCodeScope? = nil, profileIds: [String] = [], groupIds: [String] = [], capabilityGrants: [String] = [], capabilityDenies: [String] = [], dependencies: [APCodeDependency] = [], upgradePolicy: APCodeUpgradePolicy? = nil, rotationPolicy: APCodeRotationPolicy? = nil) {
        self.campaignId = campaignId
        self.templateId = templateId
        self.scope = scope
        self.profileIds = profileIds
        self.groupIds = groupIds
        self.capabilityGrants = capabilityGrants
        self.capabilityDenies = capabilityDenies
        self.dependencies = dependencies
        self.upgradePolicy = upgradePolicy
        self.rotationPolicy = rotationPolicy
    }

    /// The entitlements described by this assignment.
    public var entitlements: APCodeEntitlements {
        APCodeEntitlements(capabilityGrants: capabilityGrants, capabilityDenies: capabilityDenies, profileIds: profileIds, groupIds: groupIds)
    }

    /// Validation messages for the assignment.
    public func validationErrors() -> [String] {
        var errors: [String] = []
        if let rotationPolicy { errors.append(contentsOf: rotationPolicy.validationErrors()) }
        if let scope, scope.applicationIds.isEmpty || scope.environments.isEmpty { errors.append("A universal code scope must include at least one application and one environment.") }
        if dependencies.count > 10 { errors.append("At most 10 code dependencies are supported.") }
        return errors
    }
}

/// Errors thrown while parsing untrusted provisioning links.
public enum APProvisioningLinkError: Error, Sendable, Equatable, CustomStringConvertible {
    case empty
    case tooLong
    case containsControlCharacters
    case unsupportedScheme(String)
    case hostNotAllowed
    case credentialsNotAllowed
    case sensitiveParameterNotAllowed(String)
    case missingReference
    case invalidReference
    case tooManyParameters
    case invalidMetadata

    public var description: String {
        switch self {
        case .empty: return "The provisioning link is empty."
        case .tooLong: return "The provisioning link is too long."
        case .containsControlCharacters: return "The provisioning link contains control characters."
        case .unsupportedScheme(let scheme): return "The provisioning link scheme '\(scheme)' is not allowed."
        case .hostNotAllowed: return "The provisioning link host is not allowed."
        case .credentialsNotAllowed: return "Provisioning links must not contain credentials."
        case .sensitiveParameterNotAllowed(let name): return "Provisioning links must not carry sensitive parameter '\(name)' in the URL."
        case .missingReference: return "The provisioning link does not contain a redemption reference."
        case .invalidReference: return "The provisioning link redemption reference is not valid."
        case .tooManyParameters: return "The provisioning link contains too many parameters."
        case .invalidMetadata: return "The provisioning link metadata is not valid."
        }
    }
}

/// A parsed provisioning (deep) link payload.
///
/// Provisioning links are untrusted input. Parsing never registers application
/// URL schemes, never fetches the link, and never executes actions. Long-lived
/// secrets must not appear in URLs: parameters that look like codes, tokens,
/// secrets, passwords, keys, or authorization values are rejected. Prefer
/// short-lived redemption references.
public struct APProvisioningLink: Sendable, Equatable, Codable {
    /// A short-lived, single-purpose redemption reference.
    public let reference: String
    /// An optional campaign identifier to display to the user.
    public let campaignID: String?
    /// Non-sensitive display metadata from the link (bounded).
    public let metadata: [String: String]
    /// The host that produced the link, when parsed from a URL.
    public let host: String?

    private static let referencePattern = "^[A-Za-z0-9_-]{8,128}$"
    private static let sensitiveNames: Set<String> = ["code", "accesscode", "access_code", "token", "secret", "password", "passwd", "key", "apikey", "api_key", "authorization", "auth", "credential", "credentials", "session", "requesttoken", "request_token"]

    public init(reference: String, campaignID: String? = nil, metadata: [String: String] = [:], host: String? = nil) throws {
        guard reference.range(of: Self.referencePattern, options: .regularExpression) != nil else {
            throw APProvisioningLinkError.invalidReference
        }
        if let campaignID, campaignID.count > 128 || campaignID.contains(where: { $0.isNewline }) { throw APProvisioningLinkError.invalidMetadata }
        if metadata.count > 10 { throw APProvisioningLinkError.tooManyParameters }
        for (key, value) in metadata {
            if Self.isSensitiveName(key) { throw APProvisioningLinkError.sensitiveParameterNotAllowed(key) }
            guard key.count <= 40, value.count <= 200, !key.contains(where: { $0.isNewline }), !value.contains(where: { $0.isNewline }) else {
                throw APProvisioningLinkError.invalidMetadata
            }
        }
        self.reference = reference
        self.campaignID = campaignID
        self.metadata = metadata
        self.host = host
    }

    private static func isSensitiveName(_ name: String) -> Bool {
        let lowered = name.lowercased()
        if sensitiveNames.contains(lowered) { return true }
        return lowered.contains("token") || lowered.contains("secret") || lowered.contains("password") || lowered.contains("authorization") || lowered.contains("credential")
    }

    /// Parses an untrusted provisioning link string.
    ///
    /// - Parameters:
    ///   - raw: The URL string (HTTPS by default, or a developer-specified custom scheme passed in `allowedSchemes`).
    ///   - allowedSchemes: Schemes the developer explicitly accepts. Defaults to `https` only.
    ///   - allowedHosts: When provided, the URL host must be in this set.
    /// - Throws: `APProvisioningLinkError` when the link is unsafe or malformed.
    public static func parse(_ raw: String, allowedSchemes: Set<String> = ["https"], allowedHosts: Set<String>? = nil) throws -> APProvisioningLink {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw APProvisioningLinkError.empty }
        guard trimmed.count <= 2048 else { throw APProvisioningLinkError.tooLong }
        guard !trimmed.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) else {
            throw APProvisioningLinkError.containsControlCharacters
        }
        guard let components = URLComponents(string: trimmed), let scheme = components.scheme?.lowercased() else {
            throw APProvisioningLinkError.missingReference
        }
        guard allowedSchemes.map({ $0.lowercased() }).contains(scheme) else {
            throw APProvisioningLinkError.unsupportedScheme(scheme)
        }
        if components.user != nil || components.password != nil {
            throw APProvisioningLinkError.credentialsNotAllowed
        }
        let host = components.host?.lowercased()
        if scheme == "https" || scheme == "http" {
            guard let host, !host.isEmpty else { throw APProvisioningLinkError.hostNotAllowed }
            if let allowedHosts, !allowedHosts.map({ $0.lowercased() }).contains(host) {
                throw APProvisioningLinkError.hostNotAllowed
            }
        }
        let items = components.queryItems ?? []
        guard items.count <= 12 else { throw APProvisioningLinkError.tooManyParameters }
        var reference: String?
        var campaignID: String?
        var metadata: [String: String] = [:]
        for item in items {
            let name = item.name
            let value = item.value ?? ""
            if isSensitiveName(name) {
                throw APProvisioningLinkError.sensitiveParameterNotAllowed(name)
            }
            if name == "ref" || name == "reference" {
                guard reference == nil else { throw APProvisioningLinkError.invalidReference }
                guard value.range(of: referencePattern, options: .regularExpression) != nil else {
                    throw APProvisioningLinkError.invalidReference
                }
                reference = value
            } else if name == "campaign" || name == "campaignId" {
                campaignID = String(value.prefix(128))
            } else {
                guard metadata.count < 10, name.count <= 40, value.count <= 200 else { throw APProvisioningLinkError.tooManyParameters }
                metadata[name] = value
            }
        }
        guard let reference else { throw APProvisioningLinkError.missingReference }
        return try APProvisioningLink(reference: reference, campaignID: campaignID, metadata: metadata, host: host)
    }

    /// Parses a JSON deep-link payload of the form `{"ref":"...","campaign":"...","metadata":{...}}`.
    public static func parse(payload data: Data, allowedHost: String? = nil) throws -> APProvisioningLink {
        guard data.count <= 4096 else { throw APProvisioningLinkError.tooLong }
        struct Payload: Decodable {
            let ref: String?
            let reference: String?
            let campaign: String?
            let campaignId: String?
            let metadata: [String: String]?
        }
        guard let payload = try? JSONDecoder().decode(Payload.self, from: data) else {
            throw APProvisioningLinkError.invalidMetadata
        }
        guard let ref = payload.ref ?? payload.reference else { throw APProvisioningLinkError.missingReference }
        return try APProvisioningLink(reference: ref, campaignID: payload.campaign ?? payload.campaignId, metadata: payload.metadata ?? [:], host: allowedHost)
    }

    /// A redacted description suitable for logs. The reference is shortened.
    public var redactedDescription: String {
        let hint = reference.count > 4 ? "\(reference.prefix(3))…" : "…"
        return "APProvisioningLink(host: \(host ?? "custom"), ref: \(hint), campaign: \(campaignID ?? "none"))"
    }
}

extension APProvisioningLink: CustomStringConvertible {
    /// Uses the redacted description so links are not leaked in logs.
    public var description: String { redactedDescription }
}

/// Generates QR codes locally for newly created access codes.
///
/// QR images are rendered on-device with CoreImage. Access codes are never
/// sent to external QR generation services. The package provides no QR scanner.
public enum APAccessCodeQR {
    /// True when local QR rendering is available on this platform.
    public static var isSupported: Bool {
        #if canImport(CoreImage) && canImport(CoreGraphics)
        return true
        #else
        return false
        #endif
    }

    /// Renders a QR code PNG for an access code or provisioning link. Returns nil
    /// on unsupported platforms, for empty input, or when input exceeds 512 bytes.
    /// Developers should display the image only in authenticated screens and
    /// must not log the encoded content.
    public static func pngData(for text: String, scale: CGFloat = 8) -> Data? {
        #if canImport(CoreImage) && canImport(CoreGraphics)
        guard !text.isEmpty, text.utf8.count <= 512, scale > 0, scale <= 40 else { return nil }
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: scale, y: scale)) else { return nil }
        let context = CIContext()
        guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        return context.pngRepresentation(of: output, format: .RGBA8, colorSpace: colorSpace, options: [:])
        #else
        _ = text
        _ = scale
        return nil
        #endif
    }

    /// The text a QR code should encode for a code or link. Never include secrets in the link form.
    public static func payload(forCode code: String) -> String {
        code.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Builds a provisioning link that carries a short-lived reference instead of a raw access code.
    public static func provisioningLink(baseURL: URL, reference: String, campaignID: String? = nil) -> URL? {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else { return nil }
        var items = components.queryItems ?? []
        items.removeAll { $0.name == "ref" || $0.name == "campaign" }
        items.append(URLQueryItem(name: "ref", value: reference))
        if let campaignID { items.append(URLQueryItem(name: "campaign", value: campaignID)) }
        components.queryItems = items
        return components.url
    }
}
