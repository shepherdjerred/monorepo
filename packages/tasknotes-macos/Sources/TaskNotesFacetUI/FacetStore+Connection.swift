import Foundation
public import TaskNotesKit

extension FacetStore {
    public var isSyncing: Bool { localStore.isSyncing }
    public var pendingOutboxCount: Int { localStore.outbox.count }
    public var parkedMutations: [ParkedMutation] { localStore.parkedOutbox }
    public var syncToken: String? { localStore.syncToken }

    public var isPersistenceDegraded: Bool {
        isPersistenceOpenFailed || localStore.isPersistenceBlocked
    }

    public var canRecoverCorruptedDatabase: Bool {
        localStore.isPersistenceBlocked && !isPersistenceOpenFailed
    }

    public var persistenceWarning: String? {
        if isPersistenceOpenFailed {
            let detail = persistenceOpenFailureReason ?? "Unknown storage error"
            return "Local storage could not be opened (\(detail)). "
                + "Changes are temporary and will not persist after closing."
        }
        if localStore.isPersistenceBlocked {
            let detail = localStore.persistenceDegradedReason ?? "Corrupted local database"
            return
                "Local database failed to load (\(detail)). Saving is paused to protect unsent edits."
        }
        return nil
    }

    public var effectiveError: String? {
        errorBanner ?? localStore.lastError
    }

    public func clearError() {
        errorBanner = nil
        localStore.lastError = nil
    }

    public func requiresServerSwitchConfirmation(for urlString: String) -> Bool {
        guard isServerURLChange(urlString) else { return false }
        return !localStore.outbox.isEmpty || !localStore.parkedOutbox.isEmpty
    }

    public func saveConnection(
        urlString: String,
        apiToken: String,
        discardUnsyncedChanges: Bool = false
    ) async -> Bool {
        let trimmedInput = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        let candidate =
            trimmedInput.isEmpty ? FacetServerConfiguration.defaultBaseURLString : trimmedInput
        let parsedURL: URL
        do {
            parsedURL = try FacetServerConfiguration.parseBaseURL(candidate)
        } catch {
            errorBanner = error.localizedDescription
            return false
        }

        let switchingServer =
            Self.normalizedServerIdentity(parsedURL.absoluteString)
            != Self.normalizedServerIdentity(serverURLString)
        if switchingServer && (!localStore.outbox.isEmpty || !localStore.parkedOutbox.isEmpty)
            && !discardUnsyncedChanges
        {
            errorBanner =
                "You have unsynced local changes. Confirm switching servers to discard them and reset the local cache."
            return false
        }

        if switchingServer {
            do {
                try await localStore.resetForServerSwitch()
            } catch {
                errorBanner = error.localizedDescription
                return false
            }
            selectedTaskId = nil
            showsInspector = false
            completionRows = [:]
            destination = .section(.today)
        }

        return await finishConnectionSave(urlString: urlString, apiToken: apiToken)
    }

    private func finishConnectionSave(urlString: String, apiToken: String) async -> Bool {
        do {
            let validatedURL = try serverConfig.setBaseURLString(urlString)
            serverURLString = validatedURL.absoluteString
        } catch {
            errorBanner = error.localizedDescription
            return false
        }

        let trimmedToken = apiToken.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedToken.isEmpty {
            if let keychainError = tokenStore.setToken(trimmedToken) {
                errorBanner = keychainError.localizedDescription
                return false
            }
        }
        refreshTokenPresence()
        clearError()
        resetSyncBackoff()
        bumpRevision()
        if hasConfiguredToken && !isPersistenceDegraded {
            await syncNow()
        }
        return localStore.lastError == nil && errorBanner == nil
    }

    public func disconnectServer() {
        if let keychainError = tokenStore.setToken(nil) {
            errorBanner = keychainError.localizedDescription
            return
        }
        resetSyncBackoff()
        refreshTokenPresence()
    }

    public func syncNow() async {
        guard !isPersistenceDegraded, let client = makeAPIClient() else { return }
        _ = await drainPendingVoiceNoteUploads()
        do {
            try await localStore.sync(client: client)
            resetSyncBackoff()
            resolveProjectPreferences()
        } catch {
            handleSyncFailure(error)
        }
        bumpRevision()
    }

    public func retryParkedMutation(id: String) async {
        localStore.retryParkedMutation(id: id)
        bumpRevision()
        await syncNow()
    }

    public func retryAllParkedMutations() async {
        localStore.retryAllParkedMutations()
        bumpRevision()
        await syncNow()
    }

    public func discardParkedMutation(id: String) {
        localStore.discardParkedMutation(id: id)
        bumpRevision()
    }

    public func discardAllParkedMutations() {
        localStore.discardAllParkedMutations()
        bumpRevision()
    }

    internal func scheduleAutoSync() {
        bumpRevision()
        resetSyncBackoff()
        guard !isPersistenceDegraded, let client = makeAPIClient() else { return }
        if isIsolatedLaunch && serverURLString == "http://127.0.0.1:1" {
            return
        }
        _Concurrency.Task { @MainActor in
            do {
                try await localStore.sync(client: client)
                resetSyncBackoff()
                resolveProjectPreferences()
            } catch {
                handleSyncFailure(error)
            }
            bumpRevision()
        }
    }

    internal func makeAPIClient() -> FacetAPIClient? {
        switch tokenStore.token() {
        case .failure(let error):
            errorBanner = error.localizedDescription
            return nil
        case .success(let maybeToken):
            guard let token = maybeToken?.trimmingCharacters(in: .whitespacesAndNewlines),
                !token.isEmpty
            else {
                return nil
            }
            do {
                let baseURL = try serverConfig.validatedBaseURL()
                return FacetAPIClient(baseURL: baseURL, authToken: token, session: urlSession)
            } catch {
                errorBanner = error.localizedDescription
                return nil
            }
        }
    }

    internal func refreshTokenPresence() {
        switch tokenStore.token() {
        case .success(let token):
            let trimmed = token?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            hasConfiguredToken = !trimmed.isEmpty
        case .failure(let error):
            hasConfiguredToken = false
            errorBanner = error.localizedDescription
        }
    }

    private func isServerURLChange(_ urlString: String) -> Bool {
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        let candidate = trimmed.isEmpty ? FacetServerConfiguration.defaultBaseURLString : trimmed
        do {
            let parsed = try FacetServerConfiguration.parseBaseURL(candidate)
            return Self.normalizedServerIdentity(parsed.absoluteString)
                != Self.normalizedServerIdentity(serverURLString)
        } catch {
            return false
        }
    }

    internal static func normalizedServerIdentity(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard var components = URLComponents(string: trimmed) else {
            var fallback = trimmed
            while fallback.hasSuffix("/") {
                fallback.removeLast()
            }
            return fallback
        }
        components.scheme = components.scheme?.lowercased()
        components.host = components.host?.lowercased()
        var path = components.percentEncodedPath
        while path.hasSuffix("/") {
            path.removeLast()
        }
        components.percentEncodedPath = path
        return components.string ?? trimmed
    }
}
