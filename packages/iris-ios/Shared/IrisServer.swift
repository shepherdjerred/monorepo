import Foundation

struct IrisServer: Sendable {
    let root: URL

    static let live = Self(address: "https://jobs.tailnet-1a49.ts.net/")
    static var current: Self {
        #if DEBUG && targetEnvironment(simulator)
            let arguments = ProcessInfo.processInfo.arguments
            if let index = arguments.firstIndex(of: "--iris-fixture-port"),
                let port = arguments.dropFirst(index + 1).first.flatMap(UInt16.init), port > 0
            {
                return Self(address: "http://127.0.0.1:\(port)/")
            }
        #endif
        return .live
    }

    private init(address: String) {
        guard let url = URL(string: address) else {
            preconditionFailure("Invalid Iris origin")
        }
        root = url
    }

    func allows(scheme: String, host: String, port: Int) -> Bool {
        scheme == root.scheme && host.lowercased() == root.host
            && (port == root.port || (root.port == nil && [0, 443].contains(port)))
    }

    func contains(_ url: URL) -> Bool {
        guard let scheme = url.scheme, let host = url.host, url.user == nil, url.password == nil,
            url.port != 0
        else { return false }
        return allows(scheme: scheme, host: host, port: url.port ?? 0)
    }

    func isPage(_ url: URL) -> Bool {
        guard contains(url) else { return false }
        let path = url.path(percentEncoded: false)
        return ["", "/", "/new", "/library", "/brain"].contains(path)
            || (path.hasPrefix("/c/") && NotificationRoute.validSession(String(path.dropFirst(3))))
    }

    func externalURL(_ url: URL) -> URL? {
        guard ["http", "https", "tel", "mailto"].contains(url.scheme),
            url.user == nil, url.password == nil
        else { return nil }
        // Vault's own tab can close itself on the web. Safari owns its navigation here.
        if url.host == root.host, url.port == 8445,
            var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        {
            let items = (components.queryItems ?? []).filter { $0.name != "popup" }
            components.queryItems = items.isEmpty ? nil : items
            return components.url
        }
        return url
    }
}

struct NotificationRoute: Equatable, Sendable {
    enum Kind: String {
        case approval, question, plan, heartbeat, done, test
    }

    let sessionID: String
    let kind: Kind

    static func validSession(_ value: String) -> Bool {
        value.wholeMatch(of: /[a-zA-Z0-9_-]{1,128}/) != nil
    }

    init?(_ payload: [AnyHashable: Any]) {
        guard let id = payload["sessionId"] as? String, Self.validSession(id),
            let type = payload["kind"] as? String, let routeKind = Kind(rawValue: type)
        else { return nil }
        sessionID = id
        kind = routeKind
    }

    func url(on server: IrisServer) -> URL {
        let page = sessionID == "home" ? server.root : server.root.appending(path: "c/\(sessionID)")
        return kind == .approval
            ? page.appending(queryItems: [URLQueryItem(name: "irisApproval", value: "1")]) : page
    }
}

enum BridgeAction: String {
    case ready, haptic, pushStatus, enablePush, disablePush, openSettings, testPush

    init?(body: Any) {
        guard let message = body as? [String: Any],
            let version = message["version"] as? NSNumber,
            CFGetTypeID(version) == CFNumberGetTypeID(),
            version == 1, let type = message["type"] as? String
        else { return nil }
        self.init(rawValue: type)
    }
}
