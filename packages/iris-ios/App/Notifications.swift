import OSLog
import UIKit
import UserNotifications

@MainActor
final class Notifications {
    private let center = UNUserNotificationCenter.current()
    private let client = IrisClient()
    let installationID: String
    private var waiting: CheckedContinuation<Data, Error>?
    private var timeout: Task<Void, Never>?
    private var changing = false
    private var optedIn: Bool {
        get { UserDefaults.standard.bool(forKey: "notificationsEnabled") }
        set { UserDefaults.standard.set(newValue, forKey: "notificationsEnabled") }
    }

    init() {
        let key = "installationID"
        let identifier = UserDefaults.standard.string(forKey: key) ?? UUID().uuidString
        UserDefaults.standard.set(identifier, forKey: key)
        installationID = identifier
    }

    private func permission() async -> String {
        switch await center.notificationSettings().authorizationStatus {
        case .notDetermined: return "notDetermined"
        case .authorized, .ephemeral, .provisional: return "authorized"
        case .denied: return "denied"
        @unknown default: return "denied"
        }
    }

    func status() async -> [String: Any] {
        let value = await permission()
        return ["permission": value, "enabled": optedIn && value == "authorized"]
    }

    func update(enabled: Bool) async throws -> [String: Any] {
        guard !changing else { throw PushFailure.busy }
        changing = true
        defer { changing = false }
        if enabled {
            if try await center.requestAuthorization(options: [.alert, .badge, .sound]) {
                try await register()
                optedIn = true
            }
        } else {
            try await client.push(.unregister, installationID: installationID)
            optedIn = false
            UIApplication.shared.unregisterForRemoteNotifications()
        }
        return await status()
    }

    func test() async throws {
        guard optedIn, await permission() == "authorized" else { throw PushFailure.disabled }
        try await client.push(.test, installationID: installationID)
    }

    func onForeground() async {
        guard !changing, optedIn else { return }
        changing = true
        defer { changing = false }
        do {
            if await permission() == "authorized" {
                try await register()
            } else {
                try await client.push(.unregister, installationID: installationID)
                optedIn = false
            }
        } catch {
            Logger().error(
                "Push refresh failed: \(error.localizedDescription, privacy: .private)")
        }
    }

    private func register() async throws {
        let token = try await withCheckedThrowingContinuation { continuation in
            waiting = continuation
            timeout = Task {
                do {
                    try await Task.sleep(for: .seconds(15))
                    complete(.failure(PushFailure.unavailable))
                } catch is CancellationError {
                    return
                } catch {
                    complete(.failure(error))
                }
            }
            UIApplication.shared.registerForRemoteNotifications()
        }
        try await client.push(.register, installationID: installationID, token: token)
    }

    func complete(_ result: Result<Data, Error>) {
        timeout?.cancel()
        timeout = nil
        waiting?.resume(with: result)
        waiting = nil
    }
}

private enum PushFailure: LocalizedError {
    case unavailable, disabled, busy
    var errorDescription: String? {
        switch self {
        case .unavailable: "Apple push registration timed out. Check your connection and retry."
        case .disabled: "Enable Iris notifications before sending a test."
        case .busy: "Iris is updating notifications. Try again in a moment."
        }
    }
}

@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    let notifications = Notifications()
    lazy var browser = Browser(notifications: notifications)

    override init() {
        super.init()
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let review = UNNotificationAction(
            identifier: "IRIS_REVIEW", title: "Review",
            options: [.foreground, .authenticationRequired])
        center.setNotificationCategories([
            UNNotificationCategory(
                identifier: "IRIS_APPROVAL", actions: [review], intentIdentifiers: [])
        ])
        IrisWatchRelay.shared.activate { [weak self] in self?.browser.activities.followedStatus() }
    }

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        notifications.complete(.success(deviceToken))
    }

    func application(
        _ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        notifications.complete(.failure(error))
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
    ) async {
        let payload = response.notification.request.content.userInfo
        if let route = NotificationRoute(payload) {
            await open(route)
        }
    }

    func open(_ route: NotificationRoute) async {
        guard let reference = route.approvalRef else {
            browser.navigate(route)
            return
        }
        do {
            let approval = try await IrisClient().approval(reference)
            browser.navigate(
                NotificationRoute(
                    sessionID: approval.sessionId, kind: .approval, approvalID: approval.approvalId,
                    approvalResolved: approval.approvalId == nil))
        } catch {
            browser.routeError =
                "Iris could not open the approval. Check Tailscale and try the notification again."
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        // Iris already displays in-app alerts. A deliberate test should still show its banner.
        let route = NotificationRoute(notification.request.content.userInfo)
        return route?.kind == .test ? [.banner, .sound] : []
    }
}
