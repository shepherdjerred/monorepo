import Foundation

/// The XcodeGen target types applebuild builds.
enum ProductType {
    case application
    /// `bundle.unit-test`: an `.xctest` bundle, hosted by an application or
    /// standalone.
    case unitTest

    /// Settings the product type itself supplies (ProductTypes.xcspec), then
    /// XcodeGen's per-product presets for the platform.
    func defaultSettings(_ platform: Platform) -> [[String: String]] {
        switch self {
        case .application:
            return [["WRAPPER_EXTENSION": "app"]]
        case .unitTest:
            // iOS test bundles are shallow; macOS ones keep Contents/.
            let frameworks = platform.isMacBundle ? "../Frameworks" : "Frameworks"
            return [
                [
                    "WRAPPER_EXTENSION": "xctest",
                    "PRODUCT_BUNDLE_PACKAGE_TYPE": "BNDL",
                    "LD_RUNPATH_SEARCH_PATHS": "@loader_path/\(frameworks)",
                ],
                [
                    "LD_RUNPATH_SEARCH_PATHS":
                        "$(inherited) @executable_path/\(frameworks) @loader_path/\(frameworks)"
                ],
            ]
        }
    }
}

/// One application or unit-test target, resolved for a platform and configuration.
struct AppTarget {
    let spec: ProjectSpec
    let name: String
    let raw: [String: Any]
    let productType: ProductType
    /// For a hosted unit-test bundle: the application target that loads it.
    let host: String?
    let platform: Platform
    let configuration: String
    let settings: BuildSettings
    let swiftSources: [URL]
    /// C, C++, Objective-C, and Objective-C++ sources, compiled by clang as
    /// Xcode's C build rule does.
    let cFamilySources: [URL]
    /// Directories holding the target's headers. Xcode's header maps make
    /// every one of them reachable by `#include "Name.h"`.
    let headerDirectories: [URL]
    /// Files and directories copied into the bundle's resources, by bundle-relative name.
    let resources: [(source: URL, name: String)]
    /// `.xcassets` / `.icon` inputs, which only Xcode's `actool` can compile.
    let assetCatalogs: [URL]
    let productDependencies: [(package: URL, product: String)]

    init(
        spec: ProjectSpec, name: String, platform requested: Platform?, configuration: String,
        overrides: [String: String] = [:]
    ) throws {
        self.spec = spec
        self.name = name
        self.configuration = configuration
        raw = try spec.target(name)

        switch raw["type"] as? String {
        case "application": productType = .application
        case "bundle.unit-test": productType = .unitTest
        case "bundle.ui-testing":
            throw BuildError(
                "target \(name): UI-test bundles need Xcode's test runner app, which applebuild does not build"
            )
        case let type:
            throw BuildError(
                "target \(name) is a \(type ?? "untyped") target; applebuild builds application and bundle.unit-test targets"
            )
        }
        let declared = raw["platform"] as? String
        let destinations = raw["supportedDestinations"] as? [String] ?? []
        switch (declared, requested) {
        case ("macOS", nil), ("macOS", .macOS?): platform = .macOS
        case ("iOS", nil), ("iOS", .iOS?): platform = .iOS
        case ("iOS", .macCatalyst?) where destinations.contains("macCatalyst"):
            platform = .macCatalyst
        default:
            throw BuildError(
                "target \(name) (platform \(declared ?? "?")) cannot be built for \(requested?.rawValue ?? "?")"
            )
        }

        // XcodeGen presets: deployment targets, derived paths, bundle id prefix.
        var presets: [String: String] = [:]
        let deploymentSettings = [
            "macOS": "MACOSX_DEPLOYMENT_TARGET", "iOS": "IPHONEOS_DEPLOYMENT_TARGET",
        ]
        for (key, value) in spec.options["deploymentTarget"] as? [String: Any] ?? [:] {
            if let setting = deploymentSettings[key] { presets[setting] = try settingString(value) }
        }
        switch raw["deploymentTarget"] {
        case let perPlatform as [String: Any]:
            for (key, value) in perPlatform {
                if let setting = deploymentSettings[key] {
                    presets[setting] = try settingString(value)
                }
            }
        case let value?:
            if let declared, let setting = deploymentSettings[declared] {
                presets[setting] = try settingString(value)
            }
        case nil:
            break
        }
        if let prefix = spec.options["bundleIdPrefix"] as? String {
            presets["PRODUCT_BUNDLE_IDENTIFIER"] = "\(prefix).\(name)"
        }
        presets["PRODUCT_NAME"] = name
        if let info = raw["info"] as? [String: Any], let path = info["path"] as? String {
            presets["INFOPLIST_FILE"] = path
        }
        if let entitlements = raw["entitlements"] as? [String: Any],
            let path = entitlements["path"] as? String
        {
            presets["CODE_SIGN_ENTITLEMENTS"] = path
        }

        // Names Xcode derives from other settings; expansion is lazy, so these
        // follow whatever PRODUCT_NAME the spec finally sets.
        let derived = [
            "CONFIGURATION": configuration,
            "TARGET_NAME": name,
            "EXECUTABLE_NAME": "$(PRODUCT_NAME)",
            "PRODUCT_MODULE_NAME": "$(PRODUCT_NAME:c99extidentifier)",
            "WRAPPER_NAME": "$(PRODUCT_NAME).$(WRAPPER_EXTENSION)",
            "DERIVE_MACCATALYST_PRODUCT_BUNDLE_IDENTIFIER": "YES",
            "SRCROOT": spec.root.path,
            "PROJECT_DIR": spec.root.path,
        ]
        var layers = [derived, platform.defaultSettings]
        let productLayers = productType.defaultSettings(platform)
        // Xcode's product-type defaults sit on the platform's; a test bundle's
        // rpaths replace the application ones rather than inheriting them.
        if productType == .unitTest { layers[1]["LD_RUNPATH_SEARCH_PATHS"] = nil }
        layers.append(productLayers[0])
        layers += [xcodeCompilerDefaults(), configurationPresets(configuration)]
        layers += productLayers.dropFirst()
        layers.append(presets)
        layers += try settingLayers(spec.raw["settings"], configuration: configuration)
        layers += try settingLayers(raw["settings"], configuration: configuration)
        if platform == .macCatalyst,
            BuildSettings(layers: layers)["DERIVE_MACCATALYST_PRODUCT_BUNDLE_IDENTIFIER"] == "YES"
        {
            layers.append(["PRODUCT_BUNDLE_IDENTIFIER": "maccatalyst.$(inherited)"])
        }
        // Command-line settings win over everything, as with `xcodebuild KEY=VALUE`.
        layers.append(overrides)
        settings = BuildSettings(layers: layers)

        // Sources.
        var swiftSources: [URL] = []
        var cFamilySources: [URL] = []
        var headerDirectories: [URL] = []
        var resources: [(URL, String)] = []
        var assetCatalogs: [URL] = []
        for entry in raw["sources"] as? [Any] ?? [] {
            let path: String
            var excludes: [String] = []
            var phase: String?
            if let string = entry as? String {
                path = string
            } else if let map = entry as? [String: Any], let string = map["path"] as? String {
                path = string
                excludes = map["excludes"] as? [String] ?? []
                phase = map["buildPhase"] as? String
            } else {
                throw BuildError("target \(name): unsupported sources entry \(entry)")
            }
            let root = spec.root.appendingPathComponent(path)
            for file in try enumerateSources(root, excludes: excludes) {
                let ext = file.pathExtension
                if ["xcassets", "icon"].contains(ext) {
                    assetCatalogs.append(file)
                } else if phase == nil && ext == "swift" {
                    swiftSources.append(file)
                } else if phase == nil && clangLanguages[ext] != nil {
                    cFamilySources.append(file)
                } else if phase == nil && ["h", "hh", "hpp", "hxx"].contains(ext) {
                    // An application's headers are neither compiled nor copied.
                    let directory = file.deletingLastPathComponent()
                    if !headerDirectories.contains(directory) {
                        headerDirectories.append(directory)
                    }
                } else if phase == nil
                    && ["metal", "storyboard", "xib", "intentdefinition", "xcstrings"].contains(ext)
                {
                    throw BuildError(
                        "target \(name): \(file.lastPathComponent) needs a build rule applebuild does not implement"
                    )
                } else if phase == nil || phase == "resources" {
                    resources.append((file, file.lastPathComponent))
                } else {
                    throw BuildError("target \(name): buildPhase \(phase ?? "") is not supported")
                }
            }
        }
        self.swiftSources = swiftSources.sorted { $0.path < $1.path }
        self.cFamilySources = cFamilySources.sorted { $0.path < $1.path }
        self.headerDirectories = headerDirectories
        self.resources = resources
        self.assetCatalogs = assetCatalogs

        let packages = try spec.localPackages()
        var products: [(URL, String)] = []
        var host: String?
        for dependency in raw["dependencies"] as? [[String: Any]] ?? [] {
            if let target = dependency["target"] as? String, productType == .unitTest {
                // A test bundle's application dependency hosts it, as XcodeGen's TEST_HOST does.
                guard host == nil, try spec.target(target)["type"] as? String == "application"
                else {
                    throw BuildError(
                        "target \(name): a unit-test bundle may depend on one application target, its host"
                    )
                }
                host = target
            } else if let package = dependency["package"] as? String {
                guard let url = packages[package], let product = dependency["product"] as? String
                else {
                    throw BuildError(
                        "target \(name): package dependency \(package) needs a local package and a product"
                    )
                }
                products.append((url, product))
            } else {
                throw BuildError(
                    "target \(name): only package-product dependencies are supported, not \(dependency)"
                )
            }
        }
        productDependencies = products
        self.host = host
    }

    var architectures: [String] {
        if let archs = settings["ARCHS"], !archs.isEmpty, archs != "$(ARCHS_STANDARD)" {
            return archs.split(separator: " ").map(String.init)
        }
        return settings.bool("ONLY_ACTIVE_ARCH") ? ["arm64"] : platform.standardArchitectures
    }
}

/// Files under a source path, with XcodeGen's `excludes` globs applied.
/// Bundle-like directories (`.xcassets`, `.icon`, `.lproj`, `.bundle`) are
/// returned whole, as Xcode treats them as single items.
private func enumerateSources(_ root: URL, excludes: [String]) throws -> [URL] {
    let manager = FileManager.default
    guard manager.fileExists(atPath: root.path) else {
        throw BuildError("source path \(root.path) does not exist")
    }
    func excluded(_ relative: String) -> Bool {
        excludes.contains {
            fnmatch($0, relative, 0) == 0
                || fnmatch($0, (relative as NSString).lastPathComponent, 0) == 0
        }
    }
    guard manager.isDirectory(root),
        !["xcassets", "icon", "lproj", "bundle"].contains(root.pathExtension)
    else {
        return [root]
    }
    var results: [URL] = []
    func walk(_ directory: URL, relative: String) throws {
        for name in try manager.contentsOfDirectory(atPath: directory.path).sorted()
        where !name.hasPrefix(".") {
            let url = directory.appendingPathComponent(name)
            let path = relative.isEmpty ? name : "\(relative)/\(name)"
            if excluded(path) { continue }
            if manager.isDirectory(url),
                !["xcassets", "icon", "lproj", "bundle"].contains(url.pathExtension)
            {
                try walk(url, relative: path)
            } else {
                results.append(url)
            }
        }
    }
    try walk(root, relative: "")
    return results
}

/// The compiled package products one architecture of the app links.
struct PackageBuild {
    /// Swift Build's `Products/<configuration>` directory: swiftmodules live here.
    let products: URL?
    /// One merged object per package target, linked in whole as Xcode does.
    let objects: [URL]
    let moduleMaps: [URL]
    let frameworks: [PackageFramework]
    let resourceBundles: [URL]

    static let none = PackageBuild(
        products: nil, objects: [], moduleMaps: [], frameworks: [], resourceBundles: [])
}

/// A `type: .dynamic` package product, which Xcode embeds as a framework.
struct PackageFramework {
    let name: String
    /// The dylib with the framework install name already applied.
    let binary: URL
    let bundleIdentifier: String
}

/// Build every package product the app depends on with Swift Build — the
/// engine Xcode itself uses — by way of a generated wrapper package. Swift
/// Build gives the Xcode behaviours plain SwiftPM does not: a merged object
/// per target, resource bundles in the macOS layout, and the resource-bundle
/// accessor that looks in the app's Resources.
func buildPackages(for target: AppTarget, arch: String, work: URL, toolchain: Toolchain) throws
    -> PackageBuild
{
    guard !target.productDependencies.isEmpty else { return .none }
    let manager = FileManager.default
    let wrapper = work.appendingPathComponent("deps")
    try manager.createDirectory(
        at: wrapper.appendingPathComponent("Sources/AppDependencies"),
        withIntermediateDirectories: true)
    try Data("// Pulls the application's package products into one build.\n".utf8)
        .write(to: wrapper.appendingPathComponent("Sources/AppDependencies/AppDependencies.swift"))

    let appPlatform = target.platform == .macOS ? "macos" : "ios"
    let packages = Set(target.productDependencies.map(\.package))
    func writeManifest(platforms: [String: String]) throws {
        let names = [
            "macos": "macOS", "ios": "iOS", "maccatalyst": "macCatalyst", "tvos": "tvOS",
            "watchos": "watchOS", "visionos": "visionOS",
        ]
        let declared = try platforms.sorted { $0.key < $1.key }.map { platform, version in
            guard let name = names[platform] else {
                throw BuildError("unknown package platform \(platform)")
            }
            return ".\(name)(\"\(version)\")"
        }
        let manifest = """
            // swift-tools-version: 6.1
            // Generated by applebuild.
            import PackageDescription
            let package = Package(
              name: "AppDependencies",
              platforms: [\(declared.joined(separator: ", "))],
              products: [.library(name: "AppDependencies", type: .static, targets: ["AppDependencies"])],
              dependencies: [\(packages.map { ".package(path: \"\($0.path)\")" }.sorted().joined(separator: ", "))],
              targets: [.target(name: "AppDependencies", dependencies: [\(target.productDependencies.map { ".product(name: \"\($0.product)\", package: \"\($0.package.lastPathComponent)\")" }.joined(separator: ", "))])]
            )
            """
        try Data(manifest.utf8).write(to: wrapper.appendingPathComponent("Package.swift"))
    }
    // The wrapper must declare, per platform, at least what every package in
    // the graph requires — as the app project does for Xcode — so describe the
    // graph first, then write the final manifest.
    let appMinimum = try target.platform.deploymentTarget(target.settings)
    try writeManifest(platforms: [appPlatform: appMinimum])
    let graph = try describeGraph(wrapper)
    var platforms = graph.platforms
    platforms[appPlatform] = maxVersion(platforms[appPlatform], appMinimum)
    if target.platform == .macCatalyst {
        // Without it SwiftPM's default Mac Catalyst minimum applies, older than
        // the app's, and the packages back-deploy runtime shims the app never needs.
        platforms["maccatalyst"] = maxVersion(platforms["maccatalyst"], appMinimum)
    }
    try writeManifest(platforms: platforms)

    let scratch = work.appendingPathComponent("packages-\(arch)")
    let configuration = target.configuration.lowercased() == "debug" ? "debug" : "release"
    // The real Apple SDK, not a Swift SDK bundle: from a Swift SDK, Swift Build
    // synthesizes an SDK without the Apple one's SDKSettings, and then treats the
    // target as ELF (`.so` products, autolink extraction) and loses the Mac
    // Catalyst variant. Named explicitly: Swift Build is the default only from
    // Swift 6.3.
    try run(
        "swift",
        [
            "build", "--build-system", "swiftbuild", "--package-path", wrapper.path,
            "--scratch-path", scratch.path,
            "--triple", try target.platform.triple(arch: arch, settings: target.settings),
            "--sdk", toolchain.sdk(target.platform.sdkName).path,
            "-c", configuration, "--product", "AppDependencies",
        ])

    let productsRoot = scratch.appendingPathComponent("out/Products")
    guard
        let products = try manager.contentsOfDirectory(
            at: productsRoot, includingPropertiesForKeys: nil
        )
        .first(where: {
            manager.fileExists(
                atPath: $0.appendingPathComponent("AppDependencies.swiftmodule").path)
        })
    else {
        throw BuildError(
            "Swift Build produced no AppDependencies module under \(productsRoot.path)")
    }

    // The archive lists exactly the targets the app's products pulled in.
    let members = try capture(
        "/usr/lib/llvm-apple/bin/llvm-ar",
        ["t", products.appendingPathComponent("libAppDependencies.a").path]
    )
    .split(separator: "\n").map(String.init).filter {
        $0.hasSuffix(".o") && $0 != "AppDependencies.o"
    }
    let objects = members.map { products.appendingPathComponent($0) }

    var moduleMaps: [URL] = []
    let intermediates = scratch.appendingPathComponent("out/Intermediates.noindex")
    for directory in try manager.contentsOfDirectory(
        at: intermediates, includingPropertiesForKeys: nil)
    where directory.lastPathComponent.hasPrefix("GeneratedModuleMaps") {
        moduleMaps += try manager.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: nil
        )
        .filter {
            $0.pathExtension == "modulemap" && $0.lastPathComponent != "AppDependencies.modulemap"
        }
    }
    let include = products.appendingPathComponent("include")
    if manager.fileExists(atPath: include.path) {
        for directory in try manager.contentsOfDirectory(
            at: include, includingPropertiesForKeys: nil)
        {
            let map = directory.appendingPathComponent("module.modulemap")
            if manager.fileExists(atPath: map.path) { moduleMaps.append(map) }
        }
    }

    // Dynamic products: Xcode embeds them as `<Name>.framework`, with the
    // install name to match.
    let identities = graph.dynamicProductIdentities
    var frameworks: [PackageFramework] = []
    let frameworkWork = work.appendingPathComponent("frameworks-\(arch)")
    try manager.recreateDirectory(frameworkWork)
    for file in try manager.contentsOfDirectory(at: products, includingPropertiesForKeys: nil)
    where file.lastPathComponent.hasPrefix("lib") && file.pathExtension == "dylib" {
        let name = String(file.deletingPathExtension().lastPathComponent.dropFirst(3))
        guard let identity = identities[name] else {
            throw BuildError(
                "\(file.lastPathComponent) is not a dynamic product of any package in the graph")
        }
        let binary = frameworkWork.appendingPathComponent(name)
        try manager.copyReplacing(file, to: binary)
        let installName =
            target.platform.isMacBundle
            ? "@rpath/\(name).framework/Versions/A/\(name)" : "@rpath/\(name).framework/\(name)"
        try run("install_name_tool", ["-id", installName, binary.path])
        frameworks.append(
            PackageFramework(name: name, binary: binary, bundleIdentifier: "\(identity).\(name)"))
    }

    return PackageBuild(
        products: products,
        objects: objects.sorted { $0.path < $1.path },
        moduleMaps: moduleMaps.sorted { $0.path < $1.path },
        frameworks: frameworks.sorted { $0.name < $1.name },
        resourceBundles: try manager.contentsOfDirectory(
            at: products, includingPropertiesForKeys: nil
        )
        .filter { $0.pathExtension == "bundle" }.sorted { $0.path < $1.path }
    )
}

/// What the wrapper's package graph requires and provides.
private struct PackageGraph {
    /// Dynamic library product name → the identity of the package declaring
    /// it, which Xcode uses as the framework's bundle-identifier prefix.
    var dynamicProductIdentities: [String: String] = [:]
    /// Platform → the highest minimum version any package declares.
    var platforms: [String: String] = [:]
}

private func describeGraph(_ wrapper: URL) throws -> PackageGraph {
    let json = try capture(
        "swift",
        ["package", "--package-path", wrapper.path, "show-dependencies", "--format", "json"])
    guard let root = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
    else {
        throw BuildError("unreadable show-dependencies output")
    }
    var packages: [(identity: String, path: String)] = []
    func visit(_ node: [String: Any]) {
        if let identity = node["identity"] as? String, let path = node["path"] as? String,
            path != wrapper.path
        {
            packages.append((identity, path))
        }
        for child in node["dependencies"] as? [[String: Any]] ?? [] { visit(child) }
    }
    visit(root)
    var graph = PackageGraph()
    for package in packages {
        let json = try capture(
            "swift", ["package", "--package-path", package.path, "describe", "--type", "json"])
        guard
            let description = try JSONSerialization.jsonObject(with: Data(json.utf8))
                as? [String: Any]
        else {
            throw BuildError("unreadable package description for \(package.path)")
        }
        for product in description["products"] as? [[String: Any]] ?? [] {
            if let name = product["name"] as? String,
                ((product["type"] as? [String: Any])?["library"] as? [String])?.contains("dynamic")
                    == true
            {
                graph.dynamicProductIdentities[name] = package.identity
            }
        }
        for platform in description["platforms"] as? [[String: Any]] ?? [] {
            if let name = platform["name"] as? String, let version = platform["version"] as? String
            {
                graph.platforms[name] = maxVersion(graph.platforms[name], version)
            }
        }
    }
    return graph
}

private func maxVersion(_ a: String?, _ b: String) -> String {
    guard let a else { return b }
    let parse = { (v: String) in v.split(separator: ".").map { Int($0) ?? 0 } + [0, 0, 0] }
    return parse(a).lexicographicallyPrecedes(parse(b)) ? b : a
}

/// One architecture of a built application, as a test bundle it hosts needs it.
struct HostBuild {
    let executable: URL
    /// Holds the application's `.swiftmodule`, for `@testable import`.
    let modules: URL
}

/// Compile and link the target for one architecture: an application's
/// executable, or a unit-test bundle's binary (loaded by `host` when given).
///
/// Two steps, as Xcode does, so the objects outlive the link: the executable's
/// debug map points at them, and `dsymutil` reads them to build the dSYM.
func compileApp(
    _ target: AppTarget, arch: String, packages: PackageBuild, work: URL, toolchain: Toolchain,
    host: HostBuild? = nil
) throws -> URL {
    let settings = target.settings
    let manager = FileManager.default
    let sdk = toolchain.sdk(target.platform.sdkName)
    let moduleName = settings["PRODUCT_MODULE_NAME"] ?? target.name
    let objects = work.appendingPathComponent("objects")
    try manager.recreateDirectory(objects)
    let triple = try target.platform.triple(arch: arch, settings: settings)
    let common =
        toolchain.swiftcArguments(sdk: sdk, platform: target.platform) + ["-target", triple]
    // Where Xcode puts generated sources: here, the Swift module's
    // Objective-C interface header, which the target's Objective-C imports.
    let derived = work.appendingPathComponent("DerivedSources")
    try manager.recreateDirectory(derived)
    let headerSearch = try headerSearchArguments(target, derived: derived)

    // Kept with the build, like Swift Build's, so a rebuild does not recompile
    // every SDK module from its .swiftinterface.
    let moduleCache = work.deletingLastPathComponent().appendingPathComponent("ModuleCache.noindex")
    var compile =
        common + ["-module-name", moduleName, "-c", "-g", "-module-cache-path", moduleCache.path]
    compile += try swiftFlags(settings)
    if target.productType == .unitTest
        || !target.swiftSources.contains(where: { $0.lastPathComponent == "main.swift" })
    {
        compile.append("-parse-as-library")
    }
    let testing = toolchain.platformDeveloper(target.platform)
    switch target.productType {
    case .application:
        // Xcode always emits the module; a test bundle's `@testable import` reads it.
        let modules = work.appendingPathComponent("Modules")
        try manager.createDirectory(at: modules, withIntermediateDirectories: true)
        compile += [
            "-emit-module-path", modules.appendingPathComponent("\(moduleName).swiftmodule").path,
        ]
    case .unitTest:
        // XCTest and Swift Testing live in the platform, beside the SDK.
        compile += ["-Isystem", testing.appendingPathComponent("usr/lib").path]
        compile += ["-F", testing.appendingPathComponent("Library/Frameworks").path]
        if let host { compile += ["-I", host.modules.path] }
    }
    if let products = packages.products { compile += ["-I", products.path] }
    for map in packages.moduleMaps { compile += ["-Xcc", "-fmodule-map-file=\(map.path)"] }
    if let bridgingHeader = settings["SWIFT_OBJC_BRIDGING_HEADER"], !bridgingHeader.isEmpty {
        compile += [
            "-import-objc-header",
            target.spec.root.appendingPathComponent(bridgingHeader).standardizedFileURL.path,
        ]
    }
    if !target.cFamilySources.isEmpty {
        compile += headerSearch.flatMap { ["-Xcc", $0] }
        let interface = settings["SWIFT_OBJC_INTERFACE_HEADER_NAME"] ?? "\(moduleName)-Swift.h"
        compile += ["-emit-objc-header-path", derived.appendingPathComponent(interface).path]
    }
    if settings["SWIFT_COMPILATION_MODE"] == "wholemodule" {
        compile += ["-o", objects.appendingPathComponent("\(moduleName).o").path]
    } else {
        compile += ["-working-directory", objects.path]
    }
    compile += target.swiftSources.map(\.path)
    try run("swiftc", compile)

    // The C-family sources, after Swift: Objective-C may import the interface
    // header the Swift compile just wrote. clang's per-triple configuration
    // supplies the SDK, as Xcode's -isysroot does.
    let swiftObjects = try manager.contentsOfDirectory(at: objects, includingPropertiesForKeys: nil)
        .filter { $0.pathExtension == "o" }.sorted { $0.path < $1.path }
    var objectNames = Set(swiftObjects.map(\.lastPathComponent))
    var cFamilyObjects: [URL] = []
    for source in target.cFamilySources {
        let object = source.deletingPathExtension().lastPathComponent + ".o"
        guard objectNames.insert(object).inserted else {
            throw BuildError("target \(target.name): two sources compile to \(object); rename one")
        }
        guard let language = clangLanguages[source.pathExtension] else {
            throw BuildError("target \(target.name): \(source.path) is not a C-family source")
        }
        // For Mac Catalyst, clang's macabi configuration adds the iOSSupport paths.
        var arguments = ["-x", language, "-target", triple]
        arguments += try clangFlags(settings, language: language)
        arguments += headerSearch
        let output = objects.appendingPathComponent(object)
        arguments += [
            "-fmodules-cache-path=\(moduleCache.path)", "-c", source.path, "-o", output.path,
        ]
        try run("clang", arguments)
        cFamilyObjects.append(output)
    }

    let output = work.appendingPathComponent(settings["EXECUTABLE_NAME"] ?? target.name)
    var link = common + ["-emit-executable", "-o", output.path]
    // Xcode's link file list: the C-family objects in source order, then Swift's.
    link += (cFamilyObjects + swiftObjects).map(\.path)
    link += packages.objects.map(\.path)
    link += packages.frameworks.map(\.binary.path)
    var runpaths: [String] = []
    for path in settings.list("LD_RUNPATH_SEARCH_PATHS") where !runpaths.contains(path) {
        runpaths.append(path)
    }
    for path in runpaths { link += ["-Xlinker", "-rpath", "-Xlinker", path] }
    if settings.bool("DEAD_CODE_STRIPPING") { link += ["-Xlinker", "-dead_strip"] }
    // Testability links with -rdynamic, which clang passes to ld64 as this.
    if settings.bool("ENABLE_TESTABILITY") { link += ["-Xlinker", "-export_dynamic"] }
    if target.productType == .unitTest {
        link += ["-Xclang-linker", "-bundle"]
        if let host {
            link += ["-Xclang-linker", "-bundle_loader", "-Xclang-linker", host.executable.path]
        }
        link += [
            "-F", testing.appendingPathComponent("Library/Frameworks").path, "-L",
            testing.appendingPathComponent("usr/lib").path,
        ]
        // The unit-test product type's PRODUCT_SPECIFIC_LDFLAGS.
        link += ["-Xlinker", "-needed_framework", "-Xlinker", "XCTest", "-framework", "XCTest"]
        link += ["-Xlinker", "-needed-lXCTestSwiftSupport", "-lXCTestSwiftSupport"]
    }
    // Xcode links every Swift or Objective-C target with `-fobjc-link-runtime`,
    // which clang turns into this.
    link.append("-lobjc")
    // Xcode links with clang++ `-stdlib=libc++` once a target has C++ sources.
    if target.cFamilySources.contains(where: {
        clangLanguages[$0.pathExtension]?.hasSuffix("c++") == true
    }) {
        link.append("-lc++")
    }
    try run("swiftc", link)
    return output
}
