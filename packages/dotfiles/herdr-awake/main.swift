import Darwin
import Foundation

private let marker = URL(fileURLWithPath: "/var/db/com.jerred.herdr-awake.pending")

private struct AwakeError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
    init(_ message: String) { self.message = message }
}

private func pmset(_ arguments: String...) throws -> String {
    let process = Process()
    let output = Pipe()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/pmset")
    process.arguments = arguments
    process.standardOutput = output
    try process.run()
    let data = output.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    guard process.terminationStatus == 0 else {
        throw AwakeError(
            "pmset \(arguments.joined(separator: " ")) failed (\(process.terminationStatus)).")
    }
    guard let result = String(data: data, encoding: .utf8) else {
        throw AwakeError("pmset output was not valid UTF-8.")
    }
    return result
}

private final class AwakeService {
    var active: Bool { FileManager.default.fileExists(atPath: marker.path) }

    func sleepDisabled() throws -> Bool {
        try pmset("-g").split(separator: "\n").contains {
            $0.split(whereSeparator: { $0.isWhitespace }) == ["SleepDisabled", "1"]
        }
    }

    func start() throws {
        if try sleepDisabled() {
            guard active else {
                throw AwakeError("Another app or setting has already disabled system sleep.")
            }
            return
        }
        // Record ownership first so launchd can recover after a crash or reboot.
        try Data().write(to: marker, options: .atomic)
        do {
            _ = try pmset("-a", "disablesleep", "1")
            guard try sleepDisabled() else {
                throw AwakeError("macOS did not disable system sleep.")
            }
        } catch {
            try stop()
            throw error
        }
    }

    func stop() throws {
        guard active else { return }
        _ = try pmset("-a", "disablesleep", "0")
        guard try !sleepDisabled() else { throw AwakeError("macOS did not restore system sleep.") }
        try FileManager.default.removeItem(at: marker)
    }

    func reply(to command: UInt8) throws -> String {
        switch command {
        case 49: try start()  // 1
        case 48: try stop()  // 0
        case 63: break  // ?
        default: throw AwakeError("Unrecognized Awake request.")
        }
        return try active && sleepDisabled() ? "awake" : "off"
    }
}

private func report(_ error: Error) {
    FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
}

private func requests(_ listener: Int32, uid: uid_t, service: AwakeService) -> DispatchSourceRead {
    let source = DispatchSource.makeReadSource(fileDescriptor: listener, queue: .main)
    source.setEventHandler {
        let client = accept(listener, nil, nil)
        guard client >= 0 else { return }
        defer { close(client) }
        var peer: uid_t = 0
        var group: gid_t = 0
        guard getpeereid(client, &peer, &group) == 0, peer == uid else { return }
        var timeout = timeval(tv_sec: 0, tv_usec: 250_000)
        guard
            setsockopt(
                client, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
                == 0,
            setsockopt(
                client, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
                == 0
        else { return }
        var noSignal: Int32 = 1
        guard
            setsockopt(
                client, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, socklen_t(MemoryLayout<Int32>.size))
                == 0
        else { return }
        var command: UInt8 = 0
        guard recv(client, &command, 1, 0) == 1 else { return }
        let response: String
        do {
            response = try service.reply(to: command)
        } catch {
            report(error)
            response = "error: \(error.localizedDescription)"
        }
        let data = Data("\(response)\n".utf8)
        _ = data.withUnsafeBytes { send(client, $0.baseAddress, $0.count, 0) }
    }
    source.resume()
    return source
}

private func run() throws {
    guard geteuid() == 0,
        CommandLine.arguments.count == 2,
        let uid = uid_t(CommandLine.arguments[1]), uid > 0
    else {
        throw AwakeError("Run the Herdr Awake service through its launchd installation.")
    }
    let service = AwakeService()
    try service.stop()
    var initialDescriptor: Int32 = -1
    let listener = try withUnsafeMutablePointer(to: &initialDescriptor) { placeholder in
        var descriptors = placeholder
        var count = 0
        let result = launch_activate_socket("Awake", &descriptors, &count)
        guard result == 0 else {
            throw AwakeError("Could not activate the Herdr Awake socket (\(result)).")
        }
        defer { free(descriptors) }
        guard count == 1 else { throw AwakeError("Expected one Herdr Awake socket.") }
        return descriptors[0]
    }

    signal(SIGTERM, SIG_IGN)
    let termination = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
    termination.setEventHandler {
        do {
            try service.stop()
            exit(EXIT_SUCCESS)
        } catch {
            report(error)
            exit(EXIT_FAILURE)
        }
    }
    termination.resume()
    let socket = requests(listener, uid: uid, service: service)
    withExtendedLifetime((termination, socket)) { dispatchMain() }
}

do { try run() } catch {
    report(error)
    exit(EXIT_FAILURE)
}
