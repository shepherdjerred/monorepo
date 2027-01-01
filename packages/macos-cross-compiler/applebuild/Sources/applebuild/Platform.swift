import Foundation

/// Where the image keeps the Apple SDKs and the Linux-side tools.
///
/// Linking needs nothing here: clang's per-triple configuration supplies the
/// SDK and ld64 to every Darwin link, including the ones swiftc drives.
struct Toolchain {
    let root = URL(
        fileURLWithPath: ProcessInfo.processInfo.environment["APPLE_CROSS_ROOT"] ?? "/opt/apple")
    var resourceDirectory: URL { root.appendingPathComponent("swift-resource") }
    func sdk(_ name: String) -> URL { root.appendingPathComponent("sdks/\(name)") }
    /// A platform's own Developer directory, which holds XCTest and Swift Testing.
    func platformDeveloper(_ platform: Platform) -> URL {
        root.appendingPathComponent(
            "Developer/Platforms/\(platform.supportedPlatform).platform/Developer")
    }
    var macroPlugin: String {
        root.appendingPathComponent("plugins/AppleMacros").path + "#SwiftUIMacros,PreviewsMacros"
    }

    /// Xcode's version record, as staged beside the developer directory:
    /// ("27.0", "27A5228h") → ("2700", "27A5228h").
    func xcodeVersion() throws -> (version: String, build: String) {
        let info = try readPlist(root.appendingPathComponent("version.plist"))
        guard let short = info["CFBundleShortVersionString"] as? String,
            let build = info["ProductBuildVersion"] as? String
        else {
            throw BuildError("\(root.path)/version.plist lacks the Xcode version keys")
        }
        let parts = short.split(separator: ".").map { Int($0) ?? 0 } + [0, 0]
        return (String(format: "%d%d%d", parts[0], parts[1], parts[2]), build)
    }

    /// Every Swift compile and link against an Apple SDK needs these.
    func swiftcArguments(sdk: URL, platform: Platform) -> [String] {
        var arguments = [
            "-sdk", sdk.path,
            "-resource-dir", resourceDirectory.path,
            "-load-plugin-executable", macroPlugin,
        ]
        if platform == .macCatalyst {
            // Apple's compiler adds the iOSSupport tree ahead of the regular
            // frameworks for a macabi target; the upstream one does not.
            let support = sdk.appendingPathComponent("System/iOSSupport")
            arguments += [
                "-Fsystem", support.appendingPathComponent("System/Library/Frameworks").path,
                "-I", support.appendingPathComponent("usr/lib/swift").path,
                "-L", support.appendingPathComponent("usr/lib/swift").path,
                "-Xcc", "-isystem", "-Xcc", support.appendingPathComponent("usr/include").path,
            ]
        }
        return arguments
    }
}

enum Platform: String {
    case macOS = "macos"
    case iOS = "ios"
    case macCatalyst = "maccatalyst"

    var sdkName: String { self == .iOS ? "iPhoneOS.sdk" : "MacOSX.sdk" }
    func triple(arch: String, settings: BuildSettings) throws -> String {
        switch self {
        case .macOS: "\(arch)-apple-macosx\(try deploymentTarget(settings))"
        case .iOS: "\(arch)-apple-ios\(try deploymentTarget(settings))"
        case .macCatalyst: "\(arch)-apple-ios\(try deploymentTarget(settings))-macabi"
        }
    }

    var deploymentTargetSetting: String {
        self == .macOS ? "MACOSX_DEPLOYMENT_TARGET" : "IPHONEOS_DEPLOYMENT_TARGET"
    }

    func deploymentTarget(_ settings: BuildSettings) throws -> String {
        guard let version = settings[deploymentTargetSetting], !version.isEmpty else {
            throw BuildError("\(deploymentTargetSetting) is not set")
        }
        return version
    }

    /// macOS-style bundles keep everything under `Contents/`.
    var isMacBundle: Bool { self != .iOS }

    var supportedPlatform: String { self == .iOS ? "iPhoneOS" : "MacOSX" }
    var platformName: String { self == .iOS ? "iphoneos" : "macosx" }

    /// Architectures Xcode builds when `ONLY_ACTIVE_ARCH` is off.
    var standardArchitectures: [String] { self == .iOS ? ["arm64"] : ["arm64", "x86_64"] }

    /// Settings Xcode itself supplies for this platform, below every spec layer.
    var defaultSettings: [String: String] {
        var settings = [
            "DEVELOPMENT_LANGUAGE": "en",
            "PRODUCT_BUNDLE_PACKAGE_TYPE": "APPL",
            "DEAD_CODE_STRIPPING": "YES",
            "CODE_SIGN_INJECT_BASE_ENTITLEMENTS": "YES",
            "ENABLE_HARDENED_RUNTIME": "NO",
        ]
        switch self {
        case .macOS:
            settings["SDKROOT"] = "macosx"
            settings["LD_RUNPATH_SEARCH_PATHS"] = "$(inherited) @executable_path/../Frameworks"
        case .iOS:
            settings["SDKROOT"] = "iphoneos"
            settings["LD_RUNPATH_SEARCH_PATHS"] = "$(inherited) @executable_path/Frameworks"
            settings["TARGETED_DEVICE_FAMILY"] = "1"
        case .macCatalyst:
            settings["SDKROOT"] = "iphoneos"
            settings["LD_RUNPATH_SEARCH_PATHS"] = "$(inherited) @executable_path/../Frameworks"
            settings["TARGETED_DEVICE_FAMILY"] = "1"
        }
        return settings
    }
}

/// Compiler defaults Xcode applies when nothing sets them: the application
/// product type's (DarwinProductTypes.xcspec) and Clang.xcspec's own.
func xcodeCompilerDefaults() -> [String: String] {
    [
        "GCC_SYMBOLS_PRIVATE_EXTERN": "YES",
        "GCC_INLINES_ARE_PRIVATE_EXTERN": "YES",
        "GCC_OPTIMIZATION_LEVEL": "s",
        "GCC_ENABLE_PASCAL_STRINGS": "YES",
        "CLANG_ENABLE_MODULE_DEBUGGING": "YES",
        "ENABLE_NS_ASSERTIONS": "YES",
        "OTHER_CPLUSPLUSFLAGS": "$(OTHER_CFLAGS)",
        "SWIFT_OBJC_INTERFACE_HEADER_NAME": "$(PRODUCT_MODULE_NAME)-Swift.h",
    ]
}

/// XcodeGen's presets for every project: its base set (the settings that
/// change compiler output; warnings only change diagnostics) and the
/// per-configuration ones.
func configurationPresets(_ configuration: String) -> [String: String] {
    var presets = [
        "CLANG_CXX_LANGUAGE_STANDARD": "gnu++14",
        "CLANG_CXX_LIBRARY": "libc++",
        "CLANG_ENABLE_MODULES": "YES",
        "CLANG_ENABLE_OBJC_ARC": "YES",
        "CLANG_ENABLE_OBJC_WEAK": "YES",
        "ENABLE_STRICT_OBJC_MSGSEND": "YES",
        "GCC_C_LANGUAGE_STANDARD": "gnu11",
        "GCC_NO_COMMON_BLOCKS": "YES",
    ]
    if configuration.lowercased() == "debug" {
        presets.merge([
            "DEBUG_INFORMATION_FORMAT": "dwarf",
            "ENABLE_TESTABILITY": "YES",
            "GCC_DYNAMIC_NO_PIC": "NO",
            "GCC_OPTIMIZATION_LEVEL": "0",
            "GCC_PREPROCESSOR_DEFINITIONS": "$(inherited) DEBUG=1",
            "ONLY_ACTIVE_ARCH": "YES",
            "SWIFT_OPTIMIZATION_LEVEL": "-Onone",
            "SWIFT_ACTIVE_COMPILATION_CONDITIONS": "DEBUG",
        ]) { $1 }
    } else {
        presets.merge([
            "DEBUG_INFORMATION_FORMAT": "dwarf-with-dsym",
            "ENABLE_NS_ASSERTIONS": "NO",
            "SWIFT_COMPILATION_MODE": "wholemodule",
            "SWIFT_OPTIMIZATION_LEVEL": "-O",
            "VALIDATE_PRODUCT": "YES",
        ]) { $1 }
    }
    return presets
}

/// The SDK's own identity, for the `DT*` keys Xcode stamps into Info.plist.
struct SDKInfo {
    let canonicalName: String
    let version: String
    let build: String

    init(sdk: URL) throws {
        let settings = try readPlist(sdk.appendingPathComponent("SDKSettings.plist"))
        let system = try readPlist(
            sdk.appendingPathComponent("System/Library/CoreServices/SystemVersion.plist"))
        guard let name = settings["CanonicalName"] as? String,
            let sdkVersion = settings["Version"] as? String,
            let productBuild = system["ProductBuildVersion"] as? String
        else {
            throw BuildError("\(sdk.path) is missing SDK identity keys")
        }
        self.canonicalName = name
        self.version = sdkVersion
        self.build = productBuild
    }
}

func readPlist(_ url: URL) throws -> [String: Any] {
    let data = try Data(contentsOf: url)
    guard
        let plist = try PropertyListSerialization.propertyList(from: data, format: nil)
            as? [String: Any]
    else {
        throw BuildError("\(url.path) is not a property-list dictionary")
    }
    return plist
}

func writePlist(
    _ plist: [String: Any], to url: URL, format: PropertyListSerialization.PropertyListFormat
) throws {
    let data = try PropertyListSerialization.data(
        fromPropertyList: plist, format: format, options: 0)
    try data.write(to: url)
}

/// Source extension → clang language, for the sources Xcode's C build rule compiles.
let clangLanguages = [
    "c": "c", "m": "objective-c", "cc": "c++", "cpp": "c++", "cxx": "c++", "mm": "objective-c++",
]

/// Header search arguments shared by the C-family compiles and Swift's clang
/// importer: Xcode's header maps (every target header by its quoted name),
/// then `HEADER_SEARCH_PATHS`, then the derived sources.
func headerSearchArguments(_ target: AppTarget, derived: URL) throws -> [String] {
    var arguments: [String] = []
    for directory in target.headerDirectories { arguments += ["-iquote", directory.path] }
    for path in target.settings.list("USER_HEADER_SEARCH_PATHS") {
        arguments += [
            "-iquote", target.spec.root.appendingPathComponent(path).standardizedFileURL.path,
        ]
    }
    for path in target.settings.list("HEADER_SEARCH_PATHS") {
        arguments.append(
            "-I" + target.spec.root.appendingPathComponent(path).standardizedFileURL.path)
    }
    arguments.append("-I" + derived.path)
    return arguments
}

/// clang flags from Xcode build settings for one language, in the order
/// Xcode's C build rule passes them. Warning flags are left out: they change
/// diagnostics, not the object code.
func clangFlags(_ settings: BuildSettings, language: String) throws -> [String] {
    let isCPlusPlus = language.hasSuffix("c++")
    let isObjC = language.hasPrefix("objective-c")
    var flags = clangLanguageAndModuleFlags(settings, isCPlusPlus: isCPlusPlus, isObjC: isObjC)
    if settings.bool("GCC_ENABLE_PASCAL_STRINGS") { flags.append("-fpascal-strings") }
    guard let level = settings["GCC_OPTIMIZATION_LEVEL"], !level.isEmpty else {
        throw BuildError("GCC_OPTIMIZATION_LEVEL is not set")
    }
    flags.append("-O\(level)")
    if settings.bool("GCC_NO_COMMON_BLOCKS") { flags.append("-fno-common") }
    flags += settings.list("GCC_PREPROCESSOR_DEFINITIONS").map { "-D\($0)" }
    flags += clangObjCAndVisibilityFlags(settings, isCPlusPlus: isCPlusPlus, isObjC: isObjC)
    flags += settings.list(isCPlusPlus ? "OTHER_CPLUSPLUSFLAGS" : "OTHER_CFLAGS")
    return flags
}

private func clangLanguageAndModuleFlags(
    _ settings: BuildSettings, isCPlusPlus: Bool, isObjC: Bool
) -> [String] {
    var flags: [String] = []
    if isCPlusPlus {
        if let standard = settings["CLANG_CXX_LANGUAGE_STANDARD"], !standard.isEmpty {
            flags.append("-std=\(standard)")
        }
        if let library = settings["CLANG_CXX_LIBRARY"], !library.isEmpty {
            flags.append("-stdlib=\(library)")
        }
    } else if let standard = settings["GCC_C_LANGUAGE_STANDARD"], !standard.isEmpty {
        flags.append("-std=\(standard)")
    }
    if isObjC && settings.bool("CLANG_ENABLE_OBJC_ARC") {
        flags.append("-fobjc-arc")
        if settings.bool("CLANG_ENABLE_OBJC_WEAK") { flags.append("-fobjc-weak") }
    }
    if settings.bool("CLANG_ENABLE_MODULES") {
        flags.append("-fmodules")
        if isCPlusPlus { flags.append("-fno-cxx-modules") }
        if settings.bool("CLANG_ENABLE_MODULE_DEBUGGING") { flags.append("-gmodules") }
    }
    if isCPlusPlus, let mode = libraryHardening(settings) {
        flags.append("-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_\(mode.uppercased())")
    }
    return flags
}

private func clangObjCAndVisibilityFlags(
    _ settings: BuildSettings, isCPlusPlus: Bool, isObjC: Bool
) -> [String] {
    var flags: [String] = []
    if isObjC {
        if settings["ENABLE_NS_ASSERTIONS"] == "NO" { flags.append("-DNS_BLOCK_ASSERTIONS=1") }
        if settings.bool("ENABLE_STRICT_OBJC_MSGSEND") {
            flags.append("-DOBJC_OLD_DISPATCH_PROTOTYPES=0")
        }
    }
    flags.append("-g")
    // Testability exports every symbol, so it overrides hidden visibility.
    if settings.bool("GCC_SYMBOLS_PRIVATE_EXTERN") && !settings.bool("ENABLE_TESTABILITY") {
        flags.append("-fvisibility=hidden")
    }
    if isCPlusPlus && settings.bool("GCC_INLINES_ARE_PRIVATE_EXTERN") {
        flags.append("-fvisibility-inlines-hidden")
    }
    return flags
}

/// libc++'s hardening mode (`CLANG_CXX_STANDARD_LIBRARY_HARDENING`), or nil
/// for none. Unset, Clang.xcspec derives it: `debug` at -O0, and `fast` when
/// optimizing with enhanced security or C++ bounds-safe buffers on.
func libraryHardening(_ settings: BuildSettings) -> String? {
    if let mode = settings["CLANG_CXX_STANDARD_LIBRARY_HARDENING"], !mode.isEmpty { return mode }
    if settings["GCC_OPTIMIZATION_LEVEL"] == "0" { return "debug" }
    if settings.bool("ENABLE_ENHANCED_SECURITY")
        || settings.bool("ENABLE_CPLUSPLUS_BOUNDS_SAFE_BUFFERS")
    {
        return "fast"
    }
    return nil
}

/// Swift compiler flags from Xcode build settings, as Xcode's Swift build rule derives them.
func swiftFlags(_ settings: BuildSettings) throws -> [String] {
    var flags: [String] = []
    let version = settings["SWIFT_VERSION"] ?? ""
    guard let major = version.split(separator: ".").first.flatMap({ Int($0) }) else {
        throw BuildError("SWIFT_VERSION is not set")
    }
    flags += ["-swift-version", String(major)]
    flags.append(settings["SWIFT_OPTIMIZATION_LEVEL"] ?? "-Onone")
    if settings["SWIFT_COMPILATION_MODE"] == "wholemodule" { flags.append("-wmo") }
    if settings.bool("ENABLE_TESTABILITY") { flags.append("-enable-testing") }
    for condition in settings.list("SWIFT_ACTIVE_COMPILATION_CONDITIONS") {
        flags += ["-D", condition]
    }
    if settings.bool("SWIFT_TREAT_WARNINGS_AS_ERRORS") { flags.append("-warnings-as-errors") }
    if let strict = settings["SWIFT_STRICT_CONCURRENCY"], !strict.isEmpty, major < 6 {
        flags.append("-strict-concurrency=\(strict)")
    }
    if settings.bool("SWIFT_STRICT_MEMORY_SAFETY") { flags.append("-strict-memory-safety") }
    if settings["SWIFT_DEFAULT_ACTOR_ISOLATION"] == "MainActor" {
        flags += ["-default-isolation", "MainActor"]
    }
    for feature in upcomingSwiftFeatures(settings, major: major) {
        flags += ["-enable-upcoming-feature", feature]
    }
    flags += settings.list("OTHER_SWIFT_FLAGS")
    return flags
}

private func upcomingSwiftFeatures(_ settings: BuildSettings, major: Int) -> [String] {
    var features: [String] = []
    if settings.bool("SWIFT_APPROACHABLE_CONCURRENCY") {
        // Only the members still upcoming in the selected language mode, as Xcode does.
        features += ["NonisolatedNonsendingByDefault", "InferIsolatedConformances"]
        if major < 6 {
            features += [
                "InferSendableFromCaptures", "GlobalActorIsolatedTypesUsability",
                "DisableOutwardActorInference",
            ]
        }
    }
    for (key, value) in settings.all
    where key.hasPrefix("SWIFT_UPCOMING_FEATURE_") && value == "YES" {
        let words = key.dropFirst("SWIFT_UPCOMING_FEATURE_".count).split(separator: "_")
        features.append(words.map { $0.prefix(1) + $0.dropFirst().lowercased() }.joined())
    }
    return Set(features).sorted()
}
