import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Bounded retry configuration for idempotent and transient failures.
public struct APRetryPolicy: Sendable, Equatable {
    /// Total attempts including the first one. 1 disables retries.
    public let maxAttempts: Int
    /// Initial backoff delay in seconds.
    public let baseDelaySeconds: TimeInterval
    /// Maximum backoff delay in seconds.
    public let maximumDelaySeconds: TimeInterval
    /// HTTP status codes that are safe to retry.
    public let retryableStatusCodes: Set<Int>

    public init(
        maxAttempts: Int = 3,
        baseDelaySeconds: TimeInterval = 0.5,
        maximumDelaySeconds: TimeInterval = 4,
        retryableStatusCodes: Set<Int> = [408, 429, 500, 502, 503, 504]
    ) {
        self.maxAttempts = max(1, maxAttempts)
        self.baseDelaySeconds = max(0, baseDelaySeconds)
        self.maximumDelaySeconds = max(baseDelaySeconds, maximumDelaySeconds)
        self.retryableStatusCodes = retryableStatusCodes
    }

    /// Exponential backoff with a cap, no jitter (kept deterministic for tests).
    public func delay(forAttempt attempt: Int) -> TimeInterval {
        guard attempt > 1 else { return 0 }
        let raw = baseDelaySeconds * pow(2, Double(attempt - 2))
        return min(raw, maximumDelaySeconds)
    }
}

/// Network configuration for the SDK.
public struct APNetworkConfiguration: Sendable, Equatable {
    /// Timeout for a single request.
    public let requestTimeout: TimeInterval
    /// Timeout for the complete resource load.
    public let resourceTimeout: TimeInterval
    /// Bounded retry policy.
    public let retryPolicy: APRetryPolicy
    /// Maximum accepted response body size in bytes.
    public let maximumResponseBytes: Int

    public init(
        requestTimeout: TimeInterval = 15,
        resourceTimeout: TimeInterval = 30,
        retryPolicy: APRetryPolicy = APRetryPolicy(),
        maximumResponseBytes: Int = 1_048_576
    ) {
        self.requestTimeout = requestTimeout
        self.resourceTimeout = resourceTimeout
        self.retryPolicy = retryPolicy
        self.maximumResponseBytes = maximumResponseBytes
    }
}

/// The public versioned API endpoints.
public enum APAPIEndpoint: Sendable, Equatable {
    case health
    case policy
    case redeemCode
    case registerDevice
    case verifySession
    case refreshSession
    case revokeSession
    case snapshot
    case submitAccessRequest
    case accessRequestStatus(id: String)
    case cancelAccessRequest(id: String)
    case claimAccessRequest(id: String)
    case requestDeviceChallenge
    case verifyDeviceChallenge

    /// HTTP method.
    public var method: String {
        switch self {
        case .health, .policy, .snapshot, .accessRequestStatus: return "GET"
        case .cancelAccessRequest: return "DELETE"
        default: return "POST"
        }
    }

    /// URL path below the configured server URL.
    public var path: String {
        switch self {
        case .health: return "/api/v1/health"
        case .policy: return "/api/v1/policy"
        case .redeemCode: return "/api/v1/codes/redeem"
        case .registerDevice: return "/api/v1/devices/register"
        case .verifySession: return "/api/v1/sessions/verify"
        case .refreshSession: return "/api/v1/sessions/refresh"
        case .revokeSession: return "/api/v1/sessions/revoke"
        case .snapshot: return "/api/v1/snapshot"
        case .submitAccessRequest: return "/api/v1/access-requests"
        case .accessRequestStatus(let id): return "/api/v1/access-requests/\(APAPIEndpoint.segment(id))"
        case .cancelAccessRequest(let id): return "/api/v1/access-requests/\(APAPIEndpoint.segment(id))"
        case .claimAccessRequest(let id): return "/api/v1/access-requests/\(APAPIEndpoint.segment(id))/claim"
        case .requestDeviceChallenge: return "/api/v1/devices/challenge"
        case .verifyDeviceChallenge: return "/api/v1/devices/verify"
        }
    }

    /// Encodes an identifier as a single safe path segment.
    static func segment(_ value: String) -> String {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }
}

/// A transport closure abstraction over URLSession. Inject a test double to test networking.
public protocol APHTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

/// Default URLSession transport.
public struct APURLSessionTransport: APHTTPTransport {
    private let session: URLSession

    public init(session: URLSession? = nil, configuration: APNetworkConfiguration = APNetworkConfiguration()) {
        if let session {
            self.session = session
        } else {
            let config = URLSessionConfiguration.ephemeral
            config.timeoutIntervalForRequest = configuration.requestTimeout
            config.timeoutIntervalForResource = configuration.resourceTimeout
            #if !canImport(FoundationNetworking)
            config.waitsForConnectivity = false
            #endif
            config.requestCachePolicy = .reloadIgnoringLocalCacheData
            config.httpAdditionalHeaders = ["Accept-Encoding": "gzip"]
            self.session = URLSession(configuration: config)
        }
    }

    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                throw APNetworkError.invalidResponse
            }
            return (data, http)
        } catch let error as APNetworkError {
            throw error
        } catch let error as URLError {
            switch error.code {
            case .cancelled: throw APNetworkError.cancelled
            case .timedOut: throw APNetworkError.timeout
            case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed, .internationalRoamingOff:
                throw APNetworkError.offline
            case .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .secureConnectionFailed:
                throw APNetworkError.transport(error.localizedDescription)
            default:
                throw APNetworkError.transport(error.localizedDescription)
            }
        } catch is CancellationError {
            throw APNetworkError.cancelled
        } catch {
            throw APNetworkError.transport(error.localizedDescription)
        }
    }
}

/// Builds JSON URL requests for API endpoints.
public struct APRequestBuilder: Sendable {
    private let configuration: APConfiguration

    public init(configuration: APConfiguration) {
        self.configuration = configuration
    }

    /// Builds a request for an endpoint, optionally with query items and a JSON body.
    public func request(
        _ endpoint: APAPIEndpoint,
        queryItems: [URLQueryItem] = [],
        body: Data? = nil,
        requestID: String = APSecureRandom.uuidString(),
        headers: [String: String] = [:]
    ) throws -> URLRequest {
        guard var components = URLComponents(url: configuration.serverURL, resolvingAgainstBaseURL: false) else {
            throw APNetworkError.invalidURL
        }
        let basePath = components.path.hasSuffix("/") ? String(components.path.dropLast()) : components.path
        components.path = basePath + endpoint.path
        if !queryItems.isEmpty {
            components.queryItems = queryItems
        }
        guard let url = components.url else { throw APNetworkError.invalidURL }
        var request = URLRequest(url: url)
        request.httpMethod = endpoint.method
        request.timeoutInterval = configuration.networkConfiguration.requestTimeout
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("AppProvisionKit/\(configuration.sdkVersion)", forHTTPHeaderField: "User-Agent")
        request.setValue(requestID, forHTTPHeaderField: "X-AP-Request-ID")
        request.setValue(configuration.sdkVersion, forHTTPHeaderField: "X-AP-SDK-Version")
        request.setValue(configuration.applicationID, forHTTPHeaderField: "X-AP-Application-ID")
        request.setValue(configuration.environment.rawValue, forHTTPHeaderField: "X-AP-Environment")
        for (name, value) in headers {
            request.setValue(value, forHTTPHeaderField: name)
        }
        request.httpBody = body
        return request
    }
}

/// Standard error body returned by the AppProvisionKit server.
public struct APAPIErrorEnvelope: Codable, Sendable {
    public struct Detail: Codable, Sendable {
        public let code: String
        public let message: String?
        public let requestId: String?
    }
    public let error: Detail
}

/// Decodes API responses and server errors.
public struct APResponseDecoder: Sendable {
    private let maximumBytes: Int
    private let decoder: JSONDecoder

    public init(maximumBytes: Int = 1_048_576, decoder: JSONDecoder = APJSON.decoder) {
        self.maximumBytes = maximumBytes
        self.decoder = decoder
    }

    /// Decodes a successful response body or maps it to an `APNetworkError`.
    public func decode<T: Decodable>(_ type: T.Type, data: Data, response: HTTPURLResponse) throws -> T {
        guard data.count <= maximumBytes else { throw APNetworkError.responseTooLarge }
        if (200..<300).contains(response.statusCode) {
            do {
                return try decoder.decode(T.self, from: data)
            } catch {
                throw APNetworkError.decoding(String(describing: error))
            }
        }
        var code: String?
        var message: String?
        if let envelope = try? decoder.decode(APAPIErrorEnvelope.self, from: data) {
            code = envelope.error.code
            message = envelope.error.message
        }
        throw APNetworkError.http(status: response.statusCode, code: code, message: message)
    }
}

/// Performs API requests with timeouts, bounded retries, and cancellation support.
public struct APAPIClient: Sendable {
    private let configuration: APConfiguration
    private let transport: any APHTTPTransport
    private let builder: APRequestBuilder
    private let decoder: APResponseDecoder
    private let sleeper: @Sendable (TimeInterval) async throws -> Void
    private let retryPolicy: APRetryPolicy

    public init(
        configuration: APConfiguration,
        transport: any APHTTPTransport
    ) {
        self.configuration = configuration
        self.transport = transport
        self.builder = APRequestBuilder(configuration: configuration)
        self.decoder = APResponseDecoder(maximumBytes: configuration.networkConfiguration.maximumResponseBytes)
        self.retryPolicy = configuration.networkConfiguration.retryPolicy
        self.sleeper = { seconds in
            guard seconds > 0 else { return }
            try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
        }
    }

    init(
        configuration: APConfiguration,
        transport: any APHTTPTransport,
        sleeper: @escaping @Sendable (TimeInterval) async throws -> Void
    ) {
        self.configuration = configuration
        self.transport = transport
        self.builder = APRequestBuilder(configuration: configuration)
        self.decoder = APResponseDecoder(maximumBytes: configuration.networkConfiguration.maximumResponseBytes)
        self.retryPolicy = configuration.networkConfiguration.retryPolicy
        self.sleeper = sleeper
    }

    /// Checks backend and storage health.
    public func health() async throws -> APHealthResponse {
        try await execute(endpoint: .health, bodyData: nil, queryItems: [], as: APHealthResponse.self)
    }

    /// Retrieves the signed policy token for the current application and environment.
    public func fetchPolicy(context: APContextPayload) async throws -> APPolicyResponse {
        let items = context.queryItems
        return try await execute(endpoint: .policy, bodyData: nil, queryItems: items, as: APPolicyResponse.self)
    }

    /// Redeems an access code.
    public func redeemCode(request payload: APCodeRedeemPayload) async throws -> APAuthorizationResponse {
        let data = try APJSON.encoder.encode(payload)
        return try await execute(endpoint: .redeemCode, bodyData: data, queryItems: [], as: APAuthorizationResponse.self)
    }

    /// Registers or updates installation metadata.
    public func registerDevice(request payload: APDeviceRegisterPayload) async throws -> APDeviceRegisterResponse {
        let data = try APJSON.encoder.encode(payload)
        return try await execute(endpoint: .registerDevice, bodyData: data, queryItems: [], as: APDeviceRegisterResponse.self)
    }

    /// Verifies a signed authorization token with the server.
    public func verifySession(token: String, context: APContextPayload) async throws -> APSessionStatusResponse {
        let data = try APJSON.encoder.encode(APSessionTokenPayload(token: token, context: context))
        return try await execute(endpoint: .verifySession, bodyData: data, queryItems: [], as: APSessionStatusResponse.self)
    }

    /// Refreshes a signed authorization token with the server.
    public func refreshSession(token: String, context: APContextPayload) async throws -> APSessionStatusResponse {
        let data = try APJSON.encoder.encode(APSessionTokenPayload(token: token, context: context))
        return try await execute(endpoint: .refreshSession, bodyData: data, queryItems: [], as: APSessionStatusResponse.self)
    }

    /// Revokes a session with the server.
    public func revokeSession(token: String) async throws -> APRevokeResponse {
        let data = try APJSON.encoder.encode(APRevokePayload(token: token))
        return try await execute(endpoint: .revokeSession, bodyData: data, queryItems: [], as: APRevokeResponse.self)
    }

    /// Fetches the consolidated signed application snapshot. The optional
    /// authorization token adds the authorization-dependent section; the
    /// signed snapshot token is verified locally by `APSnapshotValidator`.
    public func fetchSnapshot(context: APContextPayload, platform: String? = nil, authorizationToken: String? = nil, channel: String? = nil) async throws -> APSnapshotEnvelope {
        var items = context.queryItems
        if let platform, !platform.isEmpty { items.append(URLQueryItem(name: "platform", value: platform)) }
        if let channel, !channel.isEmpty { items.append(URLQueryItem(name: "channel", value: channel)) }
        var headers: [String: String] = [:]
        if let authorizationToken, !authorizationToken.isEmpty {
            headers["Authorization"] = "Bearer \(authorizationToken)"
        }
        return try await execute(endpoint: .snapshot, bodyData: nil, queryItems: items, headers: headers, as: APSnapshotEnvelope.self)
    }

    /// Submits an access request without an access code.
    public func submitAccessRequest(payload: APAccessRequestPayload) async throws -> APAccessRequestReceipt {
        let data = try APJSON.encoder.encode(payload)
        return try await execute(endpoint: .submitAccessRequest, bodyData: data, queryItems: [], as: APAccessRequestReceipt.self)
    }

    /// Polls an access request status. The request token travels in the `x-ap-request-token` header.
    public func accessRequestStatus(requestID: String, context: APContextPayload, requestToken: String) async throws -> APAccessRequest {
        try await execute(
            endpoint: .accessRequestStatus(id: requestID),
            bodyData: nil,
            queryItems: context.queryItems,
            headers: ["x-ap-request-token": requestToken],
            as: APAccessRequest.self
        )
    }

    /// Cancels a pending access request.
    public func cancelAccessRequest(requestID: String, context: APContextPayload, requestToken: String) async throws -> APAccessRequest {
        try await execute(
            endpoint: .cancelAccessRequest(id: requestID),
            bodyData: nil,
            queryItems: context.queryItems,
            headers: ["x-ap-request-token": requestToken],
            as: APAccessRequest.self
        )
    }

    /// Claims an approved access request and returns the signed authorization session.
    public func claimAccessRequest(requestID: String, context: APContextPayload, requestToken: String) async throws -> APAuthorizationResponse {
        let data = try APJSON.encoder.encode(APSessionTokenContextPayload(context: context))
        return try await execute(
            endpoint: .claimAccessRequest(id: requestID),
            bodyData: data,
            queryItems: [],
            headers: ["x-ap-request-token": requestToken],
            as: APAuthorizationResponse.self
        )
    }

    /// Requests a single-use proof-of-possession challenge.
    public func requestDeviceChallenge(context: APContextPayload, purpose: String = "proof_of_possession") async throws -> APChallenge {
        let data = try APJSON.encoder.encode(APDeviceChallengeRequest(context: context, purpose: purpose))
        return try await execute(endpoint: .requestDeviceChallenge, bodyData: data, queryItems: [], as: APChallenge.self)
    }

    /// Submits a challenge signature for verification.
    public func verifyDeviceChallenge(challengeID: String, signature: String, context: APContextPayload) async throws -> APChallengeResponse {
        let data = try APJSON.encoder.encode(APDeviceChallengeVerifyRequest(context: context, challengeId: challengeID, signature: signature))
        return try await execute(endpoint: .verifyDeviceChallenge, bodyData: data, queryItems: [], as: APChallengeResponse.self)
    }

    private func execute<T: Decodable & Sendable>(
        endpoint: APAPIEndpoint,
        bodyData: Data?,
        queryItems: [URLQueryItem],
        headers: [String: String] = [:],
        as type: T.Type
    ) async throws -> T {
        let requestID = APSecureRandom.uuidString()
        let request = try builder.request(endpoint, queryItems: queryItems, body: bodyData, requestID: requestID, headers: headers)
        var lastStatus: Int?
        var attempt = 1
        while true {
            try Task.checkCancellation()
            do {
                let (data, response) = try await transport.send(request)
                lastStatus = response.statusCode
                return try decoder.decode(type, data: data, response: response)
            } catch let error as APNetworkError {
                let retryable: Bool
                switch error {
                case .timeout, .offline, .transport:
                    retryable = true
                case .http(let status, _, _):
                    retryable = retryPolicy.retryableStatusCodes.contains(status)
                default:
                    retryable = false
                }
                guard retryable, attempt < retryPolicy.maxAttempts else {
                    if retryable, attempt > 1 {
                        throw APNetworkError.retryExhausted(attempts: attempt, lastStatus: lastStatus)
                    }
                    throw error
                }
                let delay = retryPolicy.delay(forAttempt: attempt + 1)
                attempt += 1
                try await sleeper(delay)
            } catch is CancellationError {
                throw APNetworkError.cancelled
            } catch {
                throw APNetworkError.transport(error.localizedDescription)
            }
        }
    }
}

/// High-level network manager that exposes the configured API client and health check.
public actor APNetworkManager {
    private let client: APAPIClient
    private let logger: APLogger

    public init(configuration: APConfiguration, transport: any APHTTPTransport, logger: APLogger? = nil) {
        self.client = APAPIClient(configuration: configuration, transport: transport)
        self.logger = logger ?? APLogger(configuration: configuration.logging, category: "network")
    }

    public init(client: APAPIClient, logger: APLogger) {
        self.client = client
        self.logger = logger
    }

    /// Returns the API client.
    public func apiClient() -> APAPIClient { client }

    /// Checks whether the server is reachable and healthy.
    public func checkHealth() async -> Bool {
        do {
            let health = try await client.health()
            return health.status == "ok"
        } catch {
            logger.log(.warning, "Health check failed: \(error)")
            return false
        }
    }
}
