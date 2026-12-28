import Foundation

/// The type and message of one error in a chain.
struct ReportedCause: Equatable {
    private static let maximumCauses = 16

    let type: String
    let message: String

    init(_ error: any Error) {
        let bridged = error as NSError
        if Swift.type(of: error) is NSError.Type {
            // Its user info can hold a response body, so only the description is sent.
            type = bridged.domain
            message = "\(bridged.localizedDescription) (code \(bridged.code))"
        } else {
            type = String(reflecting: Swift.type(of: error))
            // Without a description of its own, Foundation says only "The operation
            // couldn't be completed", while the value names the case that failed.
            message =
                (error as? any LocalizedError)?.errorDescription
                ?? (error is any CustomNSError
                    ? "\(bridged.localizedDescription) (code \(bridged.code))"
                    : String(describing: error))
        }
    }

    /// The error and everything under it, deepest cause first.
    static func chain(of error: any Error) -> [ReportedCause] {
        var errors: [any Error] = [error]
        var next = 0
        while next < errors.count, errors.count < maximumCauses {
            errors.append(contentsOf: (errors[next] as NSError).underlyingErrors)
            next += 1
        }
        return errors.prefix(maximumCauses).reversed().map(ReportedCause.init)
    }
}
