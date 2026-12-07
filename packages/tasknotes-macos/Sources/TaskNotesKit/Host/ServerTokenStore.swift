public import Foundation
internal import Security
internal import Synchronization

/// Typed failure surfaced when reading or writing the Facet server token in Keychain.
public enum FacetKeychainError: Error, LocalizedError, Sendable, Equatable {
    case unreadableText
    case status(action: String, code: Int32)

    public var errorDescription: String? {
        switch self {
        case .unreadableText:
            "The stored server token is not readable UTF-8 text."
        case .status(let action, let code):
            "Could not \(action) in Keychain (OSStatus \(code))."
        }
    }
}

/// Storage boundary for the Facet server bearer token.
public protocol ServerTokenStore: Sendable {
    func token() -> Result<String?, FacetKeychainError>
    func setToken(_ token: String?) -> FacetKeychainError?
}

internal enum KeychainPartition: Sendable, Equatable {
    case dataProtection
    case legacyLogin
}

internal struct KeychainReadResult: Sendable, Equatable {
    let status: OSStatus
    let data: Data?
}

internal protocol FacetKeychainBackend: Sendable {
    func read(service: String, account: String, partition: KeychainPartition) -> KeychainReadResult
    func write(
        data: Data, service: String, account: String, partition: KeychainPartition
    ) -> OSStatus
    func delete(service: String, account: String, partition: KeychainPartition) -> OSStatus
}

private struct SystemKeychainBackend: FacetKeychainBackend {
    func read(service: String, account: String, partition: KeychainPartition) -> KeychainReadResult
    {
        var query = baseQuery(service: service, account: account, partition: partition)
        query[kSecReturnData] = true
        query[kSecMatchLimit] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = unsafe SecItemCopyMatching(query as CFDictionary, &item)
        return KeychainReadResult(status: status, data: item as? Data)
    }

    func write(
        data: Data, service: String, account: String, partition: KeychainPartition
    ) -> OSStatus {
        let base = baseQuery(service: service, account: account, partition: partition)
        let updated: [NSString: Any] = [
            kSecValueData: data,
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let updateStatus = SecItemUpdate(base as CFDictionary, updated as CFDictionary)
        if updateStatus == errSecSuccess || updateStatus != errSecItemNotFound {
            return updateStatus
        }
        var insert = base
        insert[kSecValueData] = data
        insert[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(insert as CFDictionary, nil)
    }

    func delete(service: String, account: String, partition: KeychainPartition) -> OSStatus {
        let base = baseQuery(service: service, account: account, partition: partition)
        return SecItemDelete(base as CFDictionary)
    }

    private func baseQuery(
        service: String, account: String, partition: KeychainPartition
    ) -> [NSString: Any] {
        var query: [NSString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: service,
            kSecAttrAccount: account,
        ]
        #if os(macOS)
            if partition == .dataProtection {
                query[kSecUseDataProtectionKeychain] = true
            }
        #endif
        return query
    }
}

/// System Keychain bearer-token store accessible after first device unlock on this device only.
/// Uses the Data Protection Keychain on macOS (with one-time legacy login keychain migration and
/// graceful fallback in unsigned CLI test runners) and caches the loaded token in memory.
public final class KeychainTokenStore: ServerTokenStore {
    private enum CacheState: Sendable {
        case unloaded
        case loaded(String?)
    }

    private let service: String
    private let backend: any FacetKeychainBackend
    private let usesLegacyMigration: Bool
    private let cache: Mutex<CacheState>
    private static let account = "server"

    public convenience init(service: String = "red.sjer.tasknotes.serverToken") {
        #if os(macOS)
            let legacyFallback = true
        #else
            let legacyFallback = false
        #endif
        self.init(
            service: service,
            backend: SystemKeychainBackend(),
            usesLegacyMigration: legacyFallback
        )
    }

    internal init(
        service: String = "red.sjer.tasknotes.serverToken",
        backend: any FacetKeychainBackend,
        usesLegacyMigration: Bool
    ) {
        self.service = service
        self.backend = backend
        self.usesLegacyMigration = usesLegacyMigration
        self.cache = Mutex(.unloaded)
    }

    public func invalidateCache() {
        cache.withLock { $0 = .unloaded }
    }

    public func token() -> Result<String?, FacetKeychainError> {
        if case .loaded(let cached) = cache.withLock({ $0 }) {
            return .success(cached)
        }
        let loaded = loadFromKeychain()
        if case .success(let value) = loaded {
            cache.withLock { $0 = .loaded(value) }
        }
        return loaded
    }

    public func setToken(_ token: String?) -> FacetKeychainError? {
        let normalized = (token?.isEmpty == true) ? nil : token
        guard let normalized, let data = normalized.data(using: .utf8) else {
            if let deleteError = removeFromKeychain() {
                return deleteError
            }
            cache.withLock { $0 = .loaded(nil) }
            return nil
        }

        if let writeError = writeToKeychain(data: data) {
            return writeError
        }
        cache.withLock { $0 = .loaded(normalized) }
        return nil
    }

    private func loadFromKeychain() -> Result<String?, FacetKeychainError> {
        let primary = backend.read(
            service: service, account: Self.account, partition: .dataProtection
        )
        if primary.status == errSecSuccess {
            return decodeToken(primary.data)
        }
        if usesLegacyMigration
            && (primary.status == errSecItemNotFound || primary.status == errSecMissingEntitlement)
        {
            return readAndMigrateLegacy(canMigrate: primary.status == errSecItemNotFound)
        }
        if primary.status == errSecItemNotFound {
            return .success(nil)
        }
        return .failure(.status(action: "read the stored server token", code: primary.status))
    }

    private func readAndMigrateLegacy(canMigrate: Bool) -> Result<String?, FacetKeychainError> {
        let legacy = backend.read(
            service: service, account: Self.account, partition: .legacyLogin
        )
        if legacy.status == errSecItemNotFound {
            return .success(nil)
        }
        guard legacy.status == errSecSuccess else {
            return .failure(.status(action: "read the stored server token", code: legacy.status))
        }
        let decoded = decodeToken(legacy.data)
        if canMigrate, case .success = decoded, let rawData = legacy.data {
            let migrated = backend.write(
                data: rawData, service: service, account: Self.account, partition: .dataProtection
            )
            if migrated == errSecSuccess {
                _ = backend.delete(
                    service: service, account: Self.account, partition: .legacyLogin
                )
            }
        }
        return decoded
    }

    private func writeToKeychain(data: Data) -> FacetKeychainError? {
        let primaryStatus = backend.write(
            data: data, service: service, account: Self.account, partition: .dataProtection
        )
        if primaryStatus == errSecSuccess {
            if usesLegacyMigration {
                _ = backend.delete(
                    service: service, account: Self.account, partition: .legacyLogin
                )
            }
            return nil
        }
        if usesLegacyMigration && primaryStatus == errSecMissingEntitlement {
            let fallbackStatus = backend.write(
                data: data, service: service, account: Self.account, partition: .legacyLogin
            )
            guard fallbackStatus == errSecSuccess else {
                return .status(action: "store the server token", code: fallbackStatus)
            }
            return nil
        }
        return .status(action: "store the server token", code: primaryStatus)
    }

    private func removeFromKeychain() -> FacetKeychainError? {
        let primaryStatus = backend.delete(
            service: service, account: Self.account, partition: .dataProtection
        )
        let primaryOK =
            primaryStatus == errSecSuccess || primaryStatus == errSecItemNotFound
            || (usesLegacyMigration && primaryStatus == errSecMissingEntitlement)
        guard primaryOK else {
            return .status(action: "remove the stored server token", code: primaryStatus)
        }
        if usesLegacyMigration {
            let legacyStatus = backend.delete(
                service: service, account: Self.account, partition: .legacyLogin
            )
            guard legacyStatus == errSecSuccess || legacyStatus == errSecItemNotFound else {
                return .status(action: "remove the stored server token", code: legacyStatus)
            }
        }
        return nil
    }

    private func decodeToken(_ data: Data?) -> Result<String?, FacetKeychainError> {
        guard let data, let stored = String(data: data, encoding: .utf8) else {
            return .failure(.unreadableText)
        }
        return .success(stored)
    }
}

/// Thread-safe in-memory token store for tests, previews, and isolated UI test runs.
public final class InMemoryTokenStore: ServerTokenStore {
    private let stored: Mutex<String?>

    public init(token: String? = nil) {
        let normalized = (token?.isEmpty == true) ? nil : token
        stored = Mutex(normalized)
    }

    public func token() -> Result<String?, FacetKeychainError> {
        .success(stored.withLock { $0 })
    }

    public func setToken(_ token: String?) -> FacetKeychainError? {
        stored.withLock { current in
            current = (token?.isEmpty == true) ? nil : token
        }
        return nil
    }
}
