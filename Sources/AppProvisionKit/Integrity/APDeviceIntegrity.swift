import Foundation
#if canImport(DeviceCheck) && (os(iOS) || os(macOS) || os(tvOS))
import DeviceCheck
#endif

/// Optional device integrity provider.
///
/// App Attest support is optional and platform-dependent. Unsupported
/// platforms are never treated as automatically trusted: `isSupported` is
/// false and assertion generation returns nil. Any attestation produced here
/// must be verified server-side before it grants trust.
public struct APDeviceIntegrityProvider: Sendable {
    /// Returns an App Attest assertion for a SHA-256 client data hash, or nil when unavailable.
    public typealias AssertionProvider = @Sendable (_ keyID: String, _ clientDataHash: Data) async throws -> Data?

    /// True only when a concrete provider is available on this device.
    public let isSupported: Bool
    private let assertionProvider: AssertionProvider?

    public init(isSupported: Bool = false, assertionProvider: AssertionProvider? = nil) {
        self.isSupported = isSupported && assertionProvider != nil
        self.assertionProvider = assertionProvider
    }

    /// True when the platform offers the DeviceCheck App Attest service.
    public static var platformSupportsAppAttest: Bool {
        #if canImport(DeviceCheck) && (os(iOS) || os(macOS) || os(tvOS))
        return DCAppAttestService.shared.isSupported
        #else
        return false
        #endif
    }

    /// Generates an assertion for the given key identifier and client data hash.
    /// Returns nil on unsupported platforms; callers must not treat nil as trusted.
    public func assertion(keyID: String, clientDataHash: Data) async throws -> Data? {
        guard isSupported, let assertionProvider else { return nil }
        return try await assertionProvider(keyID, clientDataHash)
    }
}

#if canImport(DeviceCheck) && (os(iOS) || os(macOS) || os(tvOS))
/// Thin async wrapper around `DCAppAttestService`. It does not register keys,
/// prompt users, or decide trust; developers and the server verify attestation.
public enum APAppAttestService {
    /// True when App Attest is available on this device.
    public static var isSupported: Bool {
        DCAppAttestService.shared.isSupported
    }

    /// Generates a new App Attest key and returns its key identifier.
    public static func generateKey() async throws -> String {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<String, Error>) in
            DCAppAttestService.shared.generateKey { keyID, error in
                if let keyID {
                    continuation.resume(returning: keyID)
                } else {
                    continuation.resume(throwing: error ?? APError.security(.integrityFailure("App Attest key generation failed.")))
                }
            }
        }
    }

    /// Attests a previously generated key with the SHA-256 hash of a server challenge.
    /// The returned attestation object must be verified server-side.
    public static func attestKey(_ keyID: String, clientDataHash: Data) async throws -> Data {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Data, Error>) in
            DCAppAttestService.shared.attestKey(keyID, clientDataHash: clientDataHash) { attestation, error in
                if let attestation {
                    continuation.resume(returning: attestation)
                } else {
                    continuation.resume(throwing: error ?? APError.security(.integrityFailure("App Attest attestation failed.")))
                }
            }
        }
    }

    /// Generates an assertion for a server challenge hash using a registered key.
    /// The server must verify the assertion before trusting the device.
    public static func generateAssertion(_ keyID: String, clientDataHash: Data) async throws -> Data {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Data, Error>) in
            DCAppAttestService.shared.generateAssertion(keyID, clientDataHash: clientDataHash) { assertion, error in
                if let assertion {
                    continuation.resume(returning: assertion)
                } else {
                    continuation.resume(throwing: error ?? APError.security(.integrityFailure("App Attest assertion failed.")))
                }
            }
        }
    }

    /// A provider backed by App Attest when supported. Unsupported platforms report
    /// `isSupported == false` and never return assertions.
    public static func integrityProvider() -> APDeviceIntegrityProvider {
        guard isSupported else { return APDeviceIntegrityProvider() }
        return APDeviceIntegrityProvider(isSupported: true) { keyID, clientDataHash in
            try await generateAssertion(keyID, clientDataHash: clientDataHash)
        }
    }
}
#endif
