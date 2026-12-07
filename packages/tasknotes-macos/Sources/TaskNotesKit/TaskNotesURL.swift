public import Foundation

/// Parsed target of a `tasknotes://` deep link.
public enum FacetURLTarget: Sendable, Equatable, Hashable {
    case destination(FacetDestination)
    case task(id: String)
    case action(FacetURLAction)
}

/// Validated `tasknotes://` deep-link parser and builder shared across macOS and iOS.
public struct TaskNotesURL: Sendable, Equatable, Hashable {
    public static let scheme = "tasknotes"

    public let target: FacetURLTarget
    public let text: String?
    public let query: String?

    public init(_ target: FacetURLTarget, text: String? = nil, query: String? = nil) {
        self.target = target
        self.text = text.flatMap { $0.isEmpty ? nil : $0 }
        self.query = query.flatMap { $0.isEmpty ? nil : $0 }
    }

    public init?(_ url: URL) {
        guard url.scheme?.lowercased() == Self.scheme else { return nil }
        guard let host = url.host()?.lowercased(), !host.isEmpty else { return nil }
        guard let pathResult = Self.extractPathComponent(of: url) else { return nil }
        guard let parsed = Self.resolve(host: host, component: pathResult) else { return nil }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let textParam =
            parsed == .action(.quickAdd)
            ? Self.queryValue(named: "text", in: items)
            : nil
        let queryParam =
            parsed == .action(.search)
            ? Self.queryValue(named: "q", in: items)
            : nil
        self.target = parsed
        self.text = textParam
        self.query = queryParam
    }

    public var url: URL {
        switch target {
        case .destination(let destination):
            Self.url(for: destination)
        case .task(let taskId):
            Self.build(host: "task", component: taskId)
        case .action(let action):
            Self.url(for: action, text: text, query: query)
        }
    }

    private enum PathComponentResult {
        case empty
        case single(String)
    }

    private static func resolve(host: String, component: PathComponentResult) -> FacetURLTarget? {
        switch component {
        case .single(let value):
            guard !value.isEmpty,
                !value.contains(".."),
                !value.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
            else { return nil }
            if host == "task" || host == "tasks" { return .task(id: value) }
            if host == "project" || host == "projects" { return .destination(.project(id: value)) }
            if ["label", "labels", "tag", "tags"].contains(host) {
                return .destination(.label(id: value))
            }
            if ["view", "filter", "filters", "saved-views"].contains(host) {
                return .destination(.filter(id: value))
            }
            return nil
        case .empty:
            if let section = FacetSection(rawValue: host) {
                return .destination(.section(section))
            }
            if host == "kanban" || host == "board" {
                return .destination(.board)
            }
            if let action = FacetURLAction(rawValue: host) {
                return .action(action)
            }
            return nil
        }
    }

    private static func url(for destination: FacetDestination) -> URL {
        switch destination {
        case .section(let section):
            build(host: section.rawValue, component: nil)
        case .board:
            build(host: "kanban", component: nil)
        case .project(let projectId):
            build(host: "project", component: projectId)
        case .label(let labelId):
            build(host: "label", component: labelId)
        case .filter(let filterId):
            build(host: "view", component: filterId)
        }
    }

    private static func url(for action: FacetURLAction, text: String?, query: String?) -> URL {
        var items: [URLQueryItem] = []
        switch action {
        case .quickAdd:
            if let text, !text.isEmpty {
                items.append(URLQueryItem(name: "text", value: text))
            }
        case .search:
            if let query, !query.isEmpty {
                items.append(URLQueryItem(name: "q", value: query))
            }
        case .queuedCapture, .settings, .browse:
            break
        }
        return build(host: action.rawValue, component: nil, queryItems: items)
    }

    private static func extractPathComponent(of url: URL) -> PathComponentResult? {
        let raw = url.path(percentEncoded: true)
        if raw.isEmpty || raw == "/" {
            return .empty
        }
        guard raw.hasPrefix("/") else { return nil }
        let parts = raw.dropFirst().split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 1, let only = parts.first,
            let decoded = String(only).removingPercentEncoding
        else { return nil }
        return .single(decoded)
    }

    private static func queryValue(named name: String, in items: [URLQueryItem]) -> String? {
        guard let found = items.first(where: { $0.name == name })?.value, !found.isEmpty else {
            return nil
        }
        return found
    }

    private static func build(
        host: String,
        component: String?,
        queryItems: [URLQueryItem] = []
    ) -> URL {
        var components = URLComponents()
        components.scheme = scheme
        components.host = host
        if let component {
            var allowed = CharacterSet.urlPathAllowed
            allowed.remove(charactersIn: "/")
            guard let encoded = component.addingPercentEncoding(withAllowedCharacters: allowed)
            else {
                preconditionFailure("tasknotes:// link component could not be encoded")
            }
            components.percentEncodedPath = "/\(encoded)"
        }
        if !queryItems.isEmpty {
            components.queryItems = queryItems
        }
        guard let built = components.url else {
            preconditionFailure("tasknotes:// link is not a valid URL for host: \(host)")
        }
        return built
    }
}
