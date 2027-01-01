import Foundation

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
        productType = try Self.resolveProductType(raw, name: name)
        platform = try Self.resolvePlatform(raw, name: name, requested: requested)
        settings = try Self.resolveSettings(
            SettingsResolutionRequest(
                spec: spec, raw: raw, name: name, platform: platform, productType: productType,
                configuration: configuration, overrides: overrides))
        let collected = try Self.collectSources(spec: spec, raw: raw, name: name)
        swiftSources = collected.swiftSources
        cFamilySources = collected.cFamilySources
        headerDirectories = collected.headerDirectories
        resources = collected.resources
        assetCatalogs = collected.assetCatalogs
        let deps = try Self.resolveDependencies(
            spec: spec, raw: raw, name: name, productType: productType)
        productDependencies = deps.products
        host = deps.host
    }

    var architectures: [String] {
        if let archs = settings["ARCHS"], !archs.isEmpty, archs != "$(ARCHS_STANDARD)" {
            return archs.split(separator: " ").map(String.init)
        }
        return settings.bool("ONLY_ACTIVE_ARCH") ? ["arm64"] : platform.standardArchitectures
    }
}

extension AppTarget {
    private struct SettingsResolutionRequest {
        let spec: ProjectSpec
        let raw: [String: Any]
        let name: String
        let platform: Platform
        let productType: ProductType
        let configuration: String
        let overrides: [String: String]
    }

    private static func resolveProductType(_ raw: [String: Any], name: String) throws -> ProductType
    {
        switch raw["type"] as? String {
        case "application": return .application
        case "bundle.unit-test": return .unitTest
        case "bundle.ui-testing":
            throw BuildError(
                "target \(name): UI-test bundles need Xcode's test runner app, "
                    + "which applebuild does not build"
            )
        case let type:
            throw BuildError(
                "target \(name) is a \(type ?? "untyped") target; "
                    + "applebuild builds application and bundle.unit-test targets"
            )
        }
    }

    private static func resolvePlatform(
        _ raw: [String: Any], name: String, requested: Platform?
    ) throws -> Platform {
        let declared = raw["platform"] as? String
        let destinations = raw["supportedDestinations"] as? [String] ?? []
        switch (declared, requested) {
        case ("macOS", nil), ("macOS", .macOS?): return .macOS
        case ("iOS", nil), ("iOS", .iOS?): return .iOS
        case ("iOS", .macCatalyst?) where destinations.contains("macCatalyst"):
            return .macCatalyst
        case _:
            throw BuildError(
                "target \(name) (platform \(declared ?? "?")) "
                    + "cannot be built for \(requested?.rawValue ?? "?")"
            )
        }
    }

    private static func resolveDeploymentTargetPresets(
        spec: ProjectSpec, raw: [String: Any]
    ) throws -> [String: String] {
        var presets: [String: String] = [:]
        let deploymentSettings = [
            "macOS": "MACOSX_DEPLOYMENT_TARGET", "iOS": "IPHONEOS_DEPLOYMENT_TARGET",
        ]
        for (key, value) in spec.options["deploymentTarget"] as? [String: Any] ?? [:] {
            if let setting = deploymentSettings[key] { presets[setting] = try settingString(value) }
        }
        let declared = raw["platform"] as? String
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
        return presets
    }

    private static func resolvePresets(
        spec: ProjectSpec, raw: [String: Any], name: String
    ) throws -> [String: String] {
        var presets = try resolveDeploymentTargetPresets(spec: spec, raw: raw)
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
        return presets
    }

    private static func resolveSettings(_ request: SettingsResolutionRequest) throws
        -> BuildSettings
    {
        let presets = try resolvePresets(
            spec: request.spec, raw: request.raw, name: request.name)
        let derived = [
            "CONFIGURATION": request.configuration,
            "TARGET_NAME": request.name,
            "EXECUTABLE_NAME": "$(PRODUCT_NAME)",
            "PRODUCT_MODULE_NAME": "$(PRODUCT_NAME:c99extidentifier)",
            "WRAPPER_NAME": "$(PRODUCT_NAME).$(WRAPPER_EXTENSION)",
            "DERIVE_MACCATALYST_PRODUCT_BUNDLE_IDENTIFIER": "YES",
            "SRCROOT": request.spec.root.path,
            "PROJECT_DIR": request.spec.root.path,
        ]
        var layers = [derived, request.platform.defaultSettings]
        let productLayers = request.productType.defaultSettings(request.platform)
        if request.productType == .unitTest { layers[1]["LD_RUNPATH_SEARCH_PATHS"] = nil }
        layers.append(productLayers[0])
        layers += [xcodeCompilerDefaults(), configurationPresets(request.configuration)]
        layers += productLayers.dropFirst()
        layers.append(presets)
        layers += try settingLayers(
            request.spec.raw["settings"], configuration: request.configuration)
        layers += try settingLayers(request.raw["settings"], configuration: request.configuration)
        if request.platform == .macCatalyst,
            BuildSettings(layers: layers)["DERIVE_MACCATALYST_PRODUCT_BUNDLE_IDENTIFIER"] == "YES"
        {
            layers.append(["PRODUCT_BUNDLE_IDENTIFIER": "maccatalyst.$(inherited)"])
        }
        layers.append(request.overrides)
        return BuildSettings(layers: layers)
    }

    private struct CollectedSources {
        var swiftSources: [URL] = []
        var cFamilySources: [URL] = []
        var headerDirectories: [URL] = []
        var resources: [(source: URL, name: String)] = []
        var assetCatalogs: [URL] = []
    }

    private static func collectSources(
        spec: ProjectSpec, raw: [String: Any], name: String
    ) throws -> CollectedSources {
        var collected = CollectedSources()
        for entry in raw["sources"] as? [Any] ?? [] {
            let parsed = try parseSourceEntry(entry, targetName: name)
            let root = spec.root.appendingPathComponent(parsed.path)
            for file in try enumerateSources(root, excludes: parsed.excludes) {
                try classifySourceFile(
                    file, phase: parsed.phase, targetName: name, into: &collected)
            }
        }
        collected.swiftSources.sort { $0.path < $1.path }
        collected.cFamilySources.sort { $0.path < $1.path }
        return collected
    }

    private struct SourceEntry {
        let path: String
        let excludes: [String]
        let phase: String?
    }

    private static func parseSourceEntry(_ entry: Any, targetName: String) throws -> SourceEntry {
        if let string = entry as? String {
            return SourceEntry(path: string, excludes: [], phase: nil)
        }
        if let map = entry as? [String: Any], let string = map["path"] as? String {
            return SourceEntry(
                path: string,
                excludes: map["excludes"] as? [String] ?? [],
                phase: map["buildPhase"] as? String)
        }
        throw BuildError("target \(targetName): unsupported sources entry \(entry)")
    }

    private static func classifySourceFile(
        _ file: URL, phase: String?, targetName: String, into collected: inout CollectedSources
    ) throws {
        let ext = file.pathExtension
        if ["xcassets", "icon"].contains(ext) {
            collected.assetCatalogs.append(file)
        } else if phase == nil && ext == "swift" {
            collected.swiftSources.append(file)
        } else if phase == nil && clangLanguages[ext] != nil {
            collected.cFamilySources.append(file)
        } else if phase == nil && ["h", "hh", "hpp", "hxx"].contains(ext) {
            let directory = file.deletingLastPathComponent()
            if !collected.headerDirectories.contains(directory) {
                collected.headerDirectories.append(directory)
            }
        } else if phase == nil
            && ["metal", "storyboard", "xib", "intentdefinition", "xcstrings"].contains(ext)
        {
            throw BuildError(
                "target \(targetName): \(file.lastPathComponent) "
                    + "needs a build rule applebuild does not implement"
            )
        } else if phase == nil || phase == "resources" {
            collected.resources.append((file, file.lastPathComponent))
        } else {
            throw BuildError("target \(targetName): buildPhase \(phase ?? "") is not supported")
        }
    }

    private static func resolveDependencies(
        spec: ProjectSpec, raw: [String: Any], name: String, productType: ProductType
    ) throws -> (products: [(package: URL, product: String)], host: String?) {
        let packages = try spec.localPackages()
        var products: [(URL, String)] = []
        var hostTarget: String?
        for dependency in raw["dependencies"] as? [[String: Any]] ?? [] {
            if let target = dependency["target"] as? String, productType == .unitTest {
                guard hostTarget == nil, try spec.target(target)["type"] as? String == "application"
                else {
                    throw BuildError(
                        "target \(name): a unit-test bundle may depend on one "
                            + "application target, its host"
                    )
                }
                hostTarget = target
            } else if let package = dependency["package"] as? String {
                guard let url = packages[package], let product = dependency["product"] as? String
                else {
                    throw BuildError(
                        "target \(name): package dependency \(package) "
                            + "needs a local package and a product"
                    )
                }
                products.append((url, product))
            } else {
                throw BuildError(
                    "target \(name): only package-product dependencies are supported, "
                        + "not \(dependency)"
                )
            }
        }
        return (products, hostTarget)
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
