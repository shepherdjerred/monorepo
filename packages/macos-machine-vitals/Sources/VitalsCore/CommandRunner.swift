import Darwin
import Foundation

enum CommandRunner {
    static let sshArguments = [
        "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
        "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no",
        "-o", "ConnectTimeout=5", "-o", "ConnectionAttempts=1",
    ]

    enum Failure: LocalizedError, Equatable {
        case timeout
        case outputLimit
        case unsuccessful(Int32, String)

        var errorDescription: String? {
            switch self {
            case .timeout: "Collection timed out"
            case .outputLimit: "Collector exceeded its output limit"
            case .unsuccessful(let status, let reason):
                reason.isEmpty ? "Collector exited with status \(status)" : reason
            }
        }
    }

    private final class Cancellation: Sendable {
        private let lock = NSLock()
        nonisolated(unsafe) private var cancelled = false

        func cancel() { lock.withLock { cancelled = true } }
        var isCancelled: Bool { lock.withLock { cancelled } }
    }

    static func run(
        _ executable: String, arguments: [String], input: Data? = nil,
        timeout: Duration = .seconds(20)
    ) async throws -> Data {
        let cancellation = Cancellation()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                DispatchQueue.global(qos: .utility).async {
                    continuation.resume(
                        with: Result {
                            try execute(executable, arguments, input, timeout, cancellation)
                        })
                }
            }
        } onCancel: {
            cancellation.cancel()
        }
    }

    private static func execute(
        _ executable: String, _ arguments: [String], _ input: Data?,
        _ timeout: Duration, _ cancellation: Cancellation
    ) throws -> Data {
        guard !cancellation.isCancelled else { throw CancellationError() }
        // File-backed stdin lets the collector read its script while we drain both outputs.
        let files = FileManager.default
        let directory = files.temporaryDirectory.appending(path: "vitals-\(UUID().uuidString)")
        try files.createDirectory(
            at: directory, withIntermediateDirectories: false,
            attributes: [.posixPermissions: 0o700]
        )
        defer { try? files.removeItem(at: directory) }
        let inputURL = directory.appending(path: "stdin")
        try (input ?? Data()).write(to: inputURL)
        let stdin = try FileHandle(forReadingFrom: inputURL)
        defer { try? stdin.close() }
        let stdout = Pipe()
        let stderr = Pipe()
        for pipe in [stdout, stderr] {
            guard fcntl(pipe.fileHandleForReading.fileDescriptor, F_SETFL, O_NONBLOCK) != -1 else {
                throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
            }
        }
        let process = Process()
        process.executableURL = URL(filePath: executable)
        process.arguments = arguments
        process.standardInput = stdin
        process.standardOutput = stdout
        process.standardError = stderr
        let deadline = ContinuousClock.now.advanced(by: timeout)
        try process.run()
        defer {
            if process.isRunning {
                process.terminate()
                Thread.sleep(forTimeInterval: 0.1)
                if process.isRunning { _ = kill(process.processIdentifier, SIGKILL) }
                process.waitUntilExit()
            }
        }
        var output = Data()
        var errors = Data()
        var buffer = [UInt8](repeating: 0, count: 64 * 1024)
        while true {
            if cancellation.isCancelled { throw CancellationError() }
            let running = process.isRunning
            if running && ContinuousClock.now >= deadline { throw Failure.timeout }
            let readOutput = try drain(stdout.fileHandleForReading, into: &output, using: &buffer)
            let readErrors = try drain(stderr.fileHandleForReading, into: &errors, using: &buffer)
            if readOutput || readErrors { continue }
            if !running { break }
            Thread.sleep(forTimeInterval: 0.01)
        }

        process.waitUntilExit()
        if cancellation.isCancelled { throw CancellationError() }
        guard process.terminationStatus == 0 else {
            let message = String(decoding: errors.prefix(8192), as: UTF8.self)
            throw Failure.unsuccessful(process.terminationStatus, classifiedError(message))
        }
        return output
    }

    private static func drain(
        _ source: FileHandle, into output: inout Data, using buffer: inout [UInt8]
    ) throws -> Bool {
        let count = buffer.withUnsafeMutableBytes {
            read(source.fileDescriptor, $0.baseAddress, $0.count)
        }
        if count == -1 {
            if errno == EINTR { return true }
            if errno == EAGAIN { return false }
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
        guard output.count + count <= 4 * 1024 * 1024 else { throw Failure.outputLimit }
        output.append(contentsOf: buffer.prefix(count))
        return count > 0
    }

    private static func classifiedError(_ stderr: String) -> String {
        if stderr.contains("Host key verification failed") {
            return "SSH host key verification failed"
        }
        if stderr.contains("Permission denied") { return "SSH or collector permission denied" }
        if stderr.contains("Could not resolve hostname") {
            return "SSH host name could not be resolved"
        }
        if stderr.contains("timed out") { return "SSH connection timed out" }
        if stderr.contains("Connection refused") { return "SSH connection refused" }
        return ""
    }
}
