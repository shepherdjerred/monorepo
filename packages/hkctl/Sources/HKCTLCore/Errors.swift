public import Foundation

public enum HKCTLError: Error, Equatable, LocalizedError, Sendable {
    case usage(String)
    case invalidBatch(String)
    case homeNotFound(String)
    case homeAmbiguous(String)
    case noPrimaryHome
    case targetNotFound(String)
    case targetAmbiguous(String)
    case destinationConflict(String)
    case operationFailed(String)
    case outputFailed(String)

    public var errorDescription: String? {
        switch self {
        case .usage(let message):
            message
        case .invalidBatch(let message):
            "Invalid batch request: \(message)"
        case .homeNotFound(let name):
            "No HomeKit home is named '\(name)'."
        case .homeAmbiguous(let name):
            "More than one HomeKit home is named '\(name)'; names must be unique for selection."
        case .noPrimaryHome:
            "HomeKit did not provide a primary home. Pass --home with an exact home name."
        case .targetNotFound(let message):
            message
        case .targetAmbiguous(let message):
            message
        case .destinationConflict(let message):
            message
        case .operationFailed(let message):
            message
        case .outputFailed(let message):
            message
        }
    }
}
