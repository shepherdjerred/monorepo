import ActivityKit
import Foundation

struct IrisActivityAttributes: ActivityAttributes, Sendable {
    enum Status: String, Codable, Hashable, Sendable {
        case running
        case needsAttention = "needsYou"
        case done
        case failed
    }

    struct ContentState: Codable, Hashable, Sendable {
        let status: Status
        let updatedAt: String

        static func running(at date: Date) -> Self {
            Self(
                status: .running,
                updatedAt: date.formatted(.iso8601))
        }
    }

    let sessionId: String
    let messageId: String

    var destination: URL? {
        var parts = URLComponents()
        parts.scheme = "red.sjer.iris"
        parts.host = "run"
        parts.queryItems = [URLQueryItem(name: "sessionId", value: sessionId)]
        return parts.url
    }

    static func destination(from url: URL) -> String? {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
            parts.scheme == "red.sjer.iris", parts.host == "run", parts.path.isEmpty,
            parts.port == nil, parts.user == nil, parts.password == nil, parts.fragment == nil,
            let items = parts.queryItems, items.count == 1, items.first?.name == "sessionId",
            let value = items.first?.value,
            value.wholeMatch(of: /(?:home|topic-[a-zA-Z0-9_-]{1,122})/) != nil
        else { return nil }
        return value
    }
}
