import Foundation

let message = "Hello from Swift on \(ProcessInfo.processInfo.operatingSystemVersionString)\n"
FileHandle.standardOutput.write(Data(message.utf8))
