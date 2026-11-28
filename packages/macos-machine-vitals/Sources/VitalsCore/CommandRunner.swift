import Foundation

enum CommandRunner {
  static let sshArguments = [
    "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
    "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no",
    "-o", "ConnectTimeout=5", "-o", "ConnectionAttempts=1",
  ]

  enum Failure: LocalizedError {
    case timeout
    case outputLimit
    case unsuccessful(Int32, String)

    var errorDescription: String? {
      switch self {
      case .timeout: "Collection timed out"
      case .outputLimit: "Collector exceeded its output limit"
      case let .unsuccessful(status, reason):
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
    // File-backed streams allow the child to write both streams while consuming
    // stdin. In particular, Windows process snapshots can exceed pipe capacity.
    let files = FileManager.default
    let directory = files.temporaryDirectory.appending(path: "vitals-\(UUID().uuidString)")
    try files.createDirectory(
      at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700]
    )
    defer { try? files.removeItem(at: directory) }
    let inputURL = directory.appending(path: "stdin")
    let outputURL = directory.appending(path: "stdout")
    let errorURL = directory.appending(path: "stderr")
    try (input ?? Data()).write(to: inputURL)
    try Data().write(to: outputURL)
    try Data().write(to: errorURL)
    let stdin = try FileHandle(forReadingFrom: inputURL)
    let stdout = try FileHandle(forWritingTo: outputURL)
    let stderr = try FileHandle(forWritingTo: errorURL)
    defer {
      try? stdin.close()
      try? stdout.close()
      try? stderr.close()
    }
    let process = Process()
    process.executableURL = URL(filePath: executable)
    process.arguments = arguments
    process.standardInput = stdin
    process.standardOutput = stdout
    process.standardError = stderr
    let deadline = ContinuousClock.now.advanced(by: timeout)
    try process.run()
    while process.isRunning {
      if cancellation.isCancelled || ContinuousClock.now >= deadline {
        process.terminate()
        Thread.sleep(forTimeInterval: 0.1)
        if process.isRunning { _ = kill(process.processIdentifier, SIGKILL) }
        process.waitUntilExit()
        if cancellation.isCancelled { throw CancellationError() }
        throw Failure.timeout
      }
      Thread.sleep(forTimeInterval: 0.025)
    }
    process.waitUntilExit()
    if cancellation.isCancelled { throw CancellationError() }
    guard process.terminationStatus == 0 else {
      let errorFile = try FileHandle(forReadingFrom: errorURL)
      defer { try? errorFile.close() }
      let stderr = String(decoding: try errorFile.read(upToCount: 8192) ?? Data(), as: UTF8.self)
      throw Failure.unsuccessful(process.terminationStatus, classifiedError(stderr))
    }
    let size = try outputURL.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    guard size <= 4 * 1024 * 1024 else { throw Failure.outputLimit }
    return try Data(contentsOf: outputURL)
  }

  private static func classifiedError(_ stderr: String) -> String {
    if stderr.contains("Host key verification failed") { return "SSH host key verification failed" }
    if stderr.contains("Permission denied") { return "SSH or collector permission denied" }
    if stderr.contains("Could not resolve hostname") {
      return "SSH host name could not be resolved"
    }
    if stderr.contains("timed out") { return "SSH connection timed out" }
    if stderr.contains("Connection refused") { return "SSH connection refused" }
    return ""
  }
}
