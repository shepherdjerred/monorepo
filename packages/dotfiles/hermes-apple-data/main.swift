import Darwin
import Foundation
import SQLite3

private let disclaimEnv = "APPLE_DATA_DISCLAIMED"
private let addressBookFile = "AddressBook-v22.abcddb"

private struct Roots {
    let messagesDB: String
    let calendarDB: String
    let accountsDB: String
    let mailRoot: String
    let addressBookSources: String

    static func current() -> Roots {
        let home = realHome()
        return Roots(
            messagesDB: home + "/Library/Messages/chat.db",
            calendarDB: home
                + "/Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb",
            accountsDB: home + "/Library/Accounts/Accounts4.sqlite",
            mailRoot: home + "/Library/Mail",
            addressBookSources: home + "/Library/Application Support/AddressBook/Sources"
        )
    }
}

private func fail(_ message: String) -> Never {
    let line = message.hasSuffix("\n") ? message : message + "\n"
    FileHandle.standardError.write(Data(line.utf8))
    Darwin.exit(1)
}

private func realHome() -> String {
    let uid = getuid()
    guard let entry = getpwuid(uid), let dir = entry.pointee.pw_dir else {
        fail("can't resolve the home directory")
    }
    let home = String(cString: dir)
    guard case .success(let resolved) = resolveExisting(home) else {
        fail("can't resolve the home directory")
    }
    return resolved
}

private enum ResolveError: Error {
    case notFound
    case denied
    case other(Int32)
}

private func resolveExisting(_ path: String) -> Result<String, ResolveError> {
    path.withCString { cString in
        errno = 0
        guard let resolved = realpath(cString, nil) else {
            let error = errno
            if error == ENOENT {
                return .failure(.notFound)
            }
            if error == EPERM || error == EACCES {
                return .failure(.denied)
            }
            return .failure(.other(error))
        }
        defer { free(resolved) }
        return .success(String(cString: resolved))
    }
}

private func isAddressBookDB(_ path: String, sources: String) -> Bool {
    let prefix = sources + "/"
    guard path.hasPrefix(prefix) else {
        return false
    }
    let rest = path.dropFirst(prefix.count)
    let parts = rest.split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count == 2, parts[1] == Substring(addressBookFile) else {
        return false
    }
    return !parts[0].isEmpty && parts[0] != "." && parts[0] != ".."
}

private func isAllowedFile(_ path: String, roots: Roots) -> Bool {
    if path == roots.messagesDB || path == roots.calendarDB || path == roots.accountsDB {
        return true
    }
    if path == roots.mailRoot || path.hasPrefix(roots.mailRoot + "/") {
        return true
    }
    return isAddressBookDB(path, sources: roots.addressBookSources)
}

private func isListableDirectory(_ path: String, roots: Roots) -> Bool {
    if path == roots.mailRoot || path.hasPrefix(roots.mailRoot + "/") {
        return true
    }
    if path == roots.addressBookSources {
        return true
    }
    let prefix = roots.addressBookSources + "/"
    guard path.hasPrefix(prefix) else {
        return false
    }
    let rest = path.dropFirst(prefix.count)
    return !rest.isEmpty && !rest.contains("/") && rest != "." && rest != ".."
}

private func requireAllowed(_ rawPath: String, roots: Roots, directory: Bool) -> String {
    let resolved: String
    switch resolveExisting(rawPath) {
    case .success(let path):
        resolved = path
    case .failure(.notFound):
        fail("not found: \(rawPath)")
    case .failure(.denied):
        fail("can't access \(rawPath) - grant Full Disk Access to AppleData.app")
    case .failure(.other(let error)):
        fail("can't resolve \(rawPath): \(String(cString: strerror(error)))")
    }
    var isDir: ObjCBool = false
    let exists = FileManager.default.fileExists(atPath: resolved, isDirectory: &isDir)
    if !exists {
        fail("not found: \(rawPath)")
    }
    if directory {
        if !isDir.boolValue {
            fail("not a directory: \(rawPath)")
        }
        if !isListableDirectory(resolved, roots: roots) {
            fail("not allowed: \(rawPath)")
        }
        return resolved
    }
    if isDir.boolValue || !isAllowedFile(resolved, roots: roots) {
        fail("not allowed: \(rawPath)")
    }
    return resolved
}

private func executablePath() -> String {
    var size = UInt32(PATH_MAX)
    var buffer = [CChar](repeating: 0, count: Int(size))
    let first = _NSGetExecutablePath(&buffer, &size)
    if first == 0 {
        return String(cString: buffer)
    }
    var bigger = [CChar](repeating: 0, count: Int(size))
    let second = _NSGetExecutablePath(&bigger, &size)
    if second != 0 {
        fail("can't resolve this executable")
    }
    return String(cString: bigger)
}

private typealias DisclaimFunction =
    @convention(c) (
        UnsafeMutablePointer<posix_spawnattr_t?>?,
        UInt32
    ) -> Int32

private func disclaimFunction() -> DisclaimFunction {
    guard
        let symbol = dlsym(
            UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim")
    else {
        fail("responsibility_spawnattrs_setdisclaim is missing")
    }
    return unsafeBitCast(symbol, to: DisclaimFunction.self)
}

private func disclaimIfNeeded() {
    if getenv(disclaimEnv) != nil {
        return
    }
    if setenv(disclaimEnv, "1", 1) != 0 {
        fail("can't mark this process as disclaimed")
    }
    var attr: posix_spawnattr_t?
    if posix_spawnattr_init(&attr) != 0 {
        fail("posix_spawnattr_init failed")
    }
    defer { posix_spawnattr_destroy(&attr) }
    if posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETEXEC)) != 0 {
        fail("posix_spawnattr_setflags failed")
    }
    if disclaimFunction()(&attr, 1) != 0 {
        fail("responsibility_spawnattrs_setdisclaim failed")
    }

    let path = executablePath()
    let args = CommandLine.arguments.map { strdup($0) }
    defer {
        for arg in args {
            free(arg)
        }
    }
    var argv = args.map { UnsafeMutablePointer<CChar>($0) }
    argv.append(nil)
    var pid: pid_t = 0
    let spawned = argv.withUnsafeMutableBufferPointer { buffer -> Int32 in
        guard let base = buffer.baseAddress else {
            return -1
        }
        return posix_spawn(&pid, path, nil, &attr, base, environ)
    }
    fail("disclaim re-exec failed: \(spawned)")
}

private func writeStdout(_ data: Data) {
    do {
        try FileHandle.standardOutput.write(contentsOf: data)
    } catch {
        fail("can't write stdout: \(error)")
    }
}

private func deniesAccess(_ code: Int32, message: String) -> Bool {
    code == SQLITE_PERM || code == SQLITE_AUTH || message.contains("authorization")
}

private func snapshotFile() -> String {
    let directory = NSTemporaryDirectory()
    var template = Array(
        (directory as NSString).appendingPathComponent("apple-data.XXXXXX").utf8CString)
    let fileDescriptor = template.withUnsafeMutableBufferPointer { buffer -> Int32 in
        guard let base = buffer.baseAddress else {
            return -1
        }
        return mkstemp(base)
    }
    if fileDescriptor < 0 {
        fail("can't create a snapshot file")
    }
    close(fileDescriptor)
    let dst = String(cString: template)
    if chmod(dst, 0o600) != 0 {
        unlink(dst)
        fail("can't restrict the snapshot file")
    }
    return dst
}

private func openReadOnly(_ src: String, snapshot dst: String) -> OpaquePointer {
    var source: OpaquePointer?
    let opened = sqlite3_open_v2(src, &source, SQLITE_OPEN_READONLY, nil)
    if opened == SQLITE_OK, let source {
        sqlite3_busy_timeout(source, 10_000)
        return source
    }
    let message = source.map { String(cString: sqlite3_errmsg($0)) } ?? "sqlite open failed"
    sqlite3_close(source)
    unlink(dst)
    if deniesAccess(opened, message: message) {
        fail("can't open \(src) (\(message)) - grant Full Disk Access to AppleData.app")
    }
    fail("can't open \(src) (\(message))")
}

private func copyDatabase(from source: OpaquePointer, to dst: String, src: String) {
    var destination: OpaquePointer?
    let opened = sqlite3_open_v2(
        dst, &destination, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nil)
    if opened != SQLITE_OK {
        let message =
            destination.map { String(cString: sqlite3_errmsg($0)) } ?? "sqlite open failed"
        sqlite3_close(source)
        sqlite3_close(destination)
        unlink(dst)
        fail("can't create the snapshot (\(message))")
    }
    guard let destination else {
        sqlite3_close(source)
        unlink(dst)
        fail("can't create the snapshot (sqlite open failed)")
    }
    guard let backup = sqlite3_backup_init(destination, "main", source, "main") else {
        let message = String(cString: sqlite3_errmsg(destination))
        sqlite3_close(source)
        sqlite3_close(destination)
        unlink(dst)
        fail("can't snapshot \(src) (\(message))")
    }
    let stepped = sqlite3_backup_step(backup, -1)
    sqlite3_backup_finish(backup)
    sqlite3_close(source)
    sqlite3_close(destination)
    if chmod(dst, 0o600) != 0 {
        unlink(dst)
        fail("can't restrict the snapshot file")
    }
    if stepped != SQLITE_DONE {
        unlink(dst)
        fail("can't snapshot \(src) (sqlite \(stepped))")
    }
}

private func snapshot(src: String) {
    let dst = snapshotFile()
    let source = openReadOnly(src, snapshot: dst)
    copyDatabase(from: source, to: dst, src: src)
    var output = Data(dst.utf8)
    output.append(0x0A)
    writeStdout(output)
}

private func list(dir: String, roots: Roots) {
    let root = URL(fileURLWithPath: dir, isDirectory: true)
    guard
        let enumerator = FileManager.default.enumerator(
            at: root,
            includingPropertiesForKeys: [.isRegularFileKey],
            options: [],
            errorHandler: { _, _ in true }
        )
    else {
        fail("can't list \(dir)")
    }
    var output = Data()
    for case let url as URL in enumerator {
        let values = try? url.resourceValues(forKeys: [.isRegularFileKey])
        guard values?.isRegularFile == true else {
            continue
        }
        guard case .success(let resolved) = resolveExisting(url.path),
            isAllowedFile(resolved, roots: roots)
        else {
            continue
        }
        output.append(contentsOf: resolved.utf8)
        output.append(0)
    }
    writeStdout(output)
}

private func read(file: String) {
    let handle: FileHandle
    do {
        handle = try FileHandle(forReadingFrom: URL(fileURLWithPath: file))
    } catch {
        fail("can't read \(file) (\(error))")
    }
    defer { try? handle.close() }
    while true {
        let chunk: Data?
        do {
            chunk = try handle.read(upToCount: 1 << 20)
        } catch {
            fail("can't read \(file) (\(error))")
        }
        guard let chunk, !chunk.isEmpty else {
            return
        }
        writeStdout(chunk)
    }
}

private func run(_ args: [String]) {
    guard let command = args.first, args.count == 2 else {
        fail("usage: apple-data snapshot|list|read <path>")
    }
    let roots = Roots.current()
    let target = args[1]
    switch command {
    case "snapshot":
        snapshot(src: requireAllowed(target, roots: roots, directory: false))
    case "list":
        list(dir: requireAllowed(target, roots: roots, directory: true), roots: roots)
    case "read":
        read(file: requireAllowed(target, roots: roots, directory: false))
    default:
        fail("usage: apple-data snapshot|list|read <path>")
    }
}

disclaimIfNeeded()
run(Array(CommandLine.arguments.dropFirst()))
