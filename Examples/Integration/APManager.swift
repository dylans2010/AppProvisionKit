import Foundation
import Observation
import AppProvisionKit

/// Example application-side wrapper around the AppProvisionKit SDK.
///
/// AppProvisionKit deliberately ships no UI and no singleton. This file shows a
/// small, production-shaped integration you can copy into your app target:
///
/// - one shared manager for the application,
/// - secure Keychain-backed storage supplied by the SDK on Apple platforms,
/// - an `@Observable` state surface for SwiftUI or UIKit,
/// - explicit access-code redemption and server refresh calls,
/// - no custom backend code and no secrets in the client.
///
/// The SDK enforces policy client-side as a product feature. It is not a
/// security boundary against a modified binary: protect valuable server-side
/// resources with your own server authentication.
@MainActor
@Observable
public final class APManager {
    /// Shared instance. Configure it once during application launch.
    public static let shared = APManager()

    /// Observation-friendly access state mirror. Optional: you can read
    /// `APProvisionManager` streams directly if you prefer.
    public private(set) var access: APAccessManager?

    /// The current resolved access state. Starts as `.uninitialized`.
    public private(set) var accessState: APAccessState = .uninitialized

    /// Human-readable message for the last failure. Safe to show to users.
    /// Never contains access codes, tokens or secrets.
    public private(set) var lastErrorMessage: String?

    /// Safe summary (policy mode, session expiry, last verified time).
    public private(set) var summary: APAccessSummary = APAccessSummary(state: .uninitialized)

    private var provisionManager: APProvisionManager?
    private var observationTask: Task<Void, Never>?

    private init() {}

    /// True when the app should show its protected content.
    public var allowsAccess: Bool { accessState.allowsAccess }

    /// True when the app should present an access-code entry screen.
    public var requiresAccessCode: Bool { accessState.requiresAccessCode }

    /// True when the SDK is waiting on the network or validating a code.
    public var isBusy: Bool {
        accessState == .initializing || accessState == .checkingPolicy || accessState == .validatingCode
    }

    /// Configures the manager once. Calling it again is a no-op unless `reset` is true.
    ///
    /// Values for `applicationID`, `signingKeyID` and `signingPublicKeyBase64`
    /// come from the AppProvisionKit Console (Applications -> Integration and
    /// Settings). The public key is not a secret. Never embed the private
    /// signing key, Blob token, or administrator secrets in an app.
    public func configure(
        applicationID: String,
        bundleIdentifier: String = Bundle.main.bundleIdentifier ?? "com.example.app",
        environment: APEnvironment = .production,
        serverURL: URL,
        signingKeyID: String,
        signingPublicKeyBase64: String,
        additionalTrustedKeys: [APTrustedSigningKey] = [],
        accountIdentity: String? = nil,
        allowsInsecureHTTP: Bool = false,
        reset: Bool = false
    ) {
        if provisionManager != nil && !reset { return }

        observationTask?.cancel()
        observationTask = nil
        lastErrorMessage = nil

        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0.0"
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "1"
        let configuration = APConfiguration(
            applicationID: applicationID,
            bundleIdentifier: bundleIdentifier,
            environment: environment,
            serverURL: serverURL,
            trustedSigningKeys: [
                APTrustedSigningKey(keyID: signingKeyID, publicKeyBase64: signingPublicKeyBase64)
            ] + additionalTrustedKeys,
            appVersion: version,
            buildNumber: build,
            allowsInsecureHTTP: allowsInsecureHTTP, // Development servers only.
            accountIdentity: accountIdentity
        )

        let manager = APProvisionManager(configuration: configuration)
        provisionManager = manager
        access = APAccessManager(provisionManager: manager)

        // Bridge the SDK's AsyncStream into observable state. The stream emits
        // the current state first, so no update is missed.
        observationTask = Task { [weak self] in
            for await summary in await manager.summaries() {
                guard let self, !Task.isCancelled else { break }
                self.summary = summary
                self.accessState = summary.state
                if let message = summary.message {
                    self.lastErrorMessage = message
                }
            }
        }
    }

    /// Starts provisioning. Call from your app's startup task, for example
    /// `.task { await APManager.shared.start() }` on the root view.
    ///
    /// Prefer `start()` over reading `accessState` immediately: initialization
    /// loads any cached policy and authorization, verifies them locally, and
    /// contacts the server when needed.
    @discardableResult
    public func start() async -> APAccessState {
        guard let manager = provisionManager else {
            lastErrorMessage = "APManager.configure(...) must be called before start()."
            return .configurationError
        }
        let state = await manager.initialize()
        accessState = state
        if let message = await manager.currentSummary.message {
            lastErrorMessage = message
        }
        return state
    }

    /// Redeems an access code entered by the user.
    ///
    /// Returns true when access is now allowed. The SDK stores the signed
    /// session in the Keychain and publishes the new state. Invalid codes are
    /// rejected with a safe message and leave the previous state unchanged.
    @discardableResult
    public func redeem(code: String) async -> Bool {
        guard let manager = provisionManager else {
            lastErrorMessage = "APManager.configure(...) must be called before redeem(code:)."
            return false
        }
        let trimmed = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            lastErrorMessage = "Enter an access code."
            return false
        }
        do {
            let state = try await manager.redeemCode(trimmed)
            accessState = state
            lastErrorMessage = nil
            return state.allowsAccess
        } catch let error as APError {
            lastErrorMessage = error.userFacingMessage
            accessState = await manager.currentAccessState
            return false
        } catch {
            lastErrorMessage = "The access code could not be redeemed. Try again."
            accessState = await manager.currentAccessState
            return false
        }
    }

    /// Re-checks the remote policy and session with the server.
    ///
    /// Call when the app returns to the foreground or when the user taps
    /// "Refresh access". Failures fall back to the SDK's offline rules.
    @discardableResult
    public func refresh() async -> APAccessState {
        guard let manager = provisionManager else { return .configurationError }
        let state = await manager.refreshAccess()
        accessState = state
        return state
    }

    /// Clears the local authorization and asks the server to revoke the session.
    /// The local authorization is removed even if the server is unreachable.
    public func signOut() async {
        guard let manager = provisionManager else { return }
        do {
            try await manager.clearAuthorization()
            accessState = await manager.currentAccessState
            lastErrorMessage = nil
        } catch {
            lastErrorMessage = "The local authorization could not be cleared."
        }
    }

    /// Returns a redacted health snapshot for diagnostics screens and bug reports.
    public func health() async -> APHealthStatus? {
        await provisionManager?.health()
    }
}

/*
 Example SwiftUI integration (put this in your own target, not in this file):

 import SwiftUI
 import AppProvisionKit

 @main
 struct ExampleApp: App {
     var body: some Scene {
         WindowGroup {
             RootView()
                 .task {
                     APManager.shared.configure(
                         applicationID: ProcessInfo.processInfo.environment["AP_APPLICATION_ID"] ?? "ap_app_replace_me",
                         environment: .production,
                         serverURL: URL(string: "https://provision.example.com")!,
                         signingKeyID: ProcessInfo.processInfo.environment["AP_SIGNING_KEY_ID"] ?? "key-2026-01",
                         signingPublicKeyBase64: ""
                     )
                     await APManager.shared.start()
                 }
         }
     }
 }

 struct RootView: View {
     @State private var code = ""
     private var manager: APManager { .shared }

     var body: some View {
         switch manager.accessState {
         case .uninitialized, .initializing, .checkingPolicy:
             ProgressView("Checking access…")
         case .authorizationRequired, .validatingCode:
             VStack(spacing: 16) {
                 Text("Enter your access code")
                 TextField("APP-XXXX-XXXX", text: $code)
                     .textInputAutocapitalization(.characters)
                     .autocorrectionDisabled()
                 Button("Continue") {
                     Task { _ = await manager.redeem(code: code) }
                 }
                 .disabled(manager.isBusy || code.trimmingCharacters(in: .whitespaces).isEmpty)
                 if let message = manager.lastErrorMessage { Text(message).foregroundStyle(.secondary) }
             }
             .padding()
         default:
             if manager.allowsAccess {
                 ContentView() // Your protected UI.
                     .task { await manager.refresh() }
             } else {
                 UnavailableView(title: "Access unavailable", message: manager.lastErrorMessage)
             }
         }
     }
 }
*/

#if canImport(SwiftUI)
import SwiftUI

/// Minimal screen for states in which the app cannot grant access.
struct UnavailableView: View {
    let title: String
    let message: String?

    var body: some View {
        VStack(spacing: 12) {
            Text(title).font(.headline)
            if let message {
                Text(message).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }
        }
        .padding()
    }
}
#endif
