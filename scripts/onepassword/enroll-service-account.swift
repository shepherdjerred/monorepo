import Darwin
import Foundation
import Security

private func fail(_ message: String) -> Never {
    fputs("\(message)\n", stderr)
    exit(1)
}

/// The same ONEPASSWORD_SERVICE_ACCOUNT selector that
/// with-service-account.sh reads: unset or "homelab" enrolls the homelab vault
/// account, "tofu-reader" the read-only OpenTofu plan account.
private let service: String = {
    switch ProcessInfo.processInfo.environment["ONEPASSWORD_SERVICE_ACCOUNT"] ?? "homelab" {
    case "homelab":
        return "monorepo-homelab-1password-service-account"
    case "tofu-reader":
        return "monorepo-homelab-tofu-reader-1password-service-account"
    case let other:
        fail("Unknown ONEPASSWORD_SERVICE_ACCOUNT: \(other); expected homelab or tofu-reader.")
    }
}()

private func validateWithOnePassword(_ token: String) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
    process.arguments = ["op", "whoami"]
    var environment = ProcessInfo.processInfo.environment
    environment["OP_SERVICE_ACCOUNT_TOKEN"] = token
    environment.removeValue(forKey: "OP_ACCOUNT")
    environment.removeValue(forKey: "OP_CONNECT_TOKEN")
    process.environment = environment
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice

    do {
        try process.run()
        process.waitUntilExit()
    } catch {
        fail("Could not validate the service account with 1Password CLI.")
    }

    guard process.terminationStatus == 0 else {
        fail("1Password rejected the service account token. Keychain was not changed.")
    }
}

private func storeInKeychain(_ token: String) {
    let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrAccount as String: NSUserName(),
        kSecAttrService as String: service,
    ]
    let value: [String: Any] = [kSecValueData as String: Data(token.utf8)]
    let updateStatus = SecItemUpdate(query as CFDictionary, value as CFDictionary)
    if updateStatus == errSecSuccess {
        return
    }
    guard updateStatus == errSecItemNotFound else {
        fail("Keychain update failed (OSStatus \(updateStatus)).")
    }

    let item = query.merging(value) { _, replacement in replacement }
    let addStatus = SecItemAdd(item as CFDictionary, nil)
    guard addStatus == errSecSuccess else {
        if addStatus == errSecWrPerm {
            fail(
                "Keychain add failed (OSStatus \(addStatus)): "
                    + "this process cannot write the login Keychain. \(outsideLoginSessionHint)"
            )
        }
        fail("Keychain add failed (OSStatus \(addStatus)).")
    }
}

private let outsideLoginSessionHint =
    "Run this from a terminal in the GUI login session. "
    + "Direct SSH sessions (such as Tailscale SSH) and processes started by an SSH login "
    + "see only the System keychain."

/// A process outside the login session resolves only the System keychain,
/// so the token could never be saved; stop before asking for it.
private func requireLoginKeychain() {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/security")
    process.arguments = ["list-keychains"]
    let output = Pipe()
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    do {
        try process.run()
    } catch {
        return
    }
    let data = output.fileHandleForReading.readDataToEndOfFile()
    let listing = String(bytes: data, encoding: .utf8) ?? ""
    process.waitUntilExit()
    guard process.terminationStatus == 0, !listing.contains("login.keychain") else {
        return
    }
    fail(
        "This process cannot see the login Keychain, so the token cannot be saved. \(outsideLoginSessionHint)"
    )
}

private func main() {
    guard isatty(STDIN_FILENO) == 1 else {
        fail("Run this installer in an interactive terminal; do not pipe the token.")
    }
    requireLoginKeychain()
    fputs("Enrolling Keychain service \(service).\n", stderr)

    var original = termios()
    guard tcgetattr(STDIN_FILENO, &original) == 0 else {
        fail("Could not prepare the terminal for hidden input.")
    }
    var hidden = original
    hidden.c_lflag &= ~tcflag_t(ECHO)
    guard tcsetattr(STDIN_FILENO, TCSANOW, &hidden) == 0 else {
        fail("Could not disable terminal echo.")
    }
    defer {
        _ = tcsetattr(STDIN_FILENO, TCSANOW, &original)
        fputs("\n", stderr)
    }

    fputs("Paste the full 1Password service account token, then press Return: ", stderr)
    guard let token = readLine(strippingNewline: true), token.hasPrefix("ops_"), token.count > 128
    else {
        fail("The token is missing or incomplete. Keychain was not changed.")
    }

    validateWithOnePassword(token)
    storeInKeychain(token)
    fputs("Service account validated and saved in Keychain as \(service).\n", stderr)
}

main()
