# AppProvisionKit Integration Example

`APManager.swift` is a reference wrapper you can copy into an Apple application target. It is not part of the Swift package.

## What it shows

- One shared, `@MainActor @Observable` manager that wraps `APProvisionManager`.
- Configuration from public values only: application ID, bundle identifier, environment, server URL, signing key ID and public key.
- Initialization through `APManager.shared.start()`, code redemption through `redeem(code:)`, remote re-check through `refresh()` and local/remote sign-out through `signOut()`.
- Safe error presentation using `APError.userFacingMessage`. Access codes, tokens and secrets are never logged or shown in error messages.

## Adding it to an app

1. In Xcode, add the package dependency:

   ```text
   https://github.com/dylans2010/AppProvisionKit
   ```

   Select the `AppProvisionKit` library product for your app target.

2. Add `APManager.swift` to your app target.

3. In the AppProvisionKit Console, register your application and open **Applications → Integration** to copy the Swift configuration snippet. Put the application ID, server URL, key ID and public key into your build configuration (they are not secrets).

4. Call `APManager.shared.configure(...)` once at launch, then `await APManager.shared.start()`.

5. Gate your protected content on `APManager.shared.allowsAccess`, show an access-code entry screen when `requiresAccessCode` is true, and handle every other state explicitly. The example `UnavailableView` shows a minimal fallback.

A complete SwiftUI root-view example is included as a comment at the bottom of `APManager.swift`.

## Rules for a safe integration

- Never embed the signing private key, Vercel Blob token, administrator password hash, session secret or code hash secret in an app. Only the public verification key belongs in the client.
- Keep one `APProvisionManager`/`APManager` per application. Do not create a new manager per screen.
- Do not store access codes in `UserDefaults`, logs, analytics or crash reports. The SDK never stores plaintext codes; it stores only the signed authorization session in the Keychain.
- Treat the SDK as a product-feature control, not a security boundary. A modified binary can bypass client checks. Protect valuable backend resources with your own server-side authentication and authorization.
- Use `allowsInsecureHTTP: true` only for local development servers. Production servers must use HTTPS.
- When you rotate signing keys in the console, add the new public key to `trustedSigningKeys` in your released app before switching the server's active key. Keep the old key in the list until older app versions are retired.

## Local development

The console server runs at `http://localhost:3000` by default (`Console/.env.local` with `AP_SERVER_URL=http://localhost:3000`). For the iOS Simulator, `localhost` refers to the Mac. For a physical device, use your Mac's LAN address and enable `allowsInsecureHTTP` for development only.

## What the SDK does for you

- Generates and stores a per-installation identifier in the Keychain.
- Fetches and verifies the signed remote policy (ES256 JWS, pinned public keys).
- Verifies the signed authorization session, its expiry, policy revision, authorization generation and device binding.
- Applies offline authorization only within the policy limits and only while the cached signed policy is unexpired.
- Sends idempotency keys for redemption so retries do not consume extra redemption slots.
- Publishes access states through `AsyncStream` and the optional `APAccessManager` observation model.
- Keeps diagnostics bounded and redacted; nothing leaves the device automatically.
