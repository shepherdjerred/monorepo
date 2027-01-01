import Foundation

let usage = """
    usage: applebuild <project.yml> --target <name> [--configuration Debug|Release]
                      [--platform macos|ios|maccatalyst] [--output <dir>] [--work <dir>]
                      [--compiled-assets <dir>] [--setting KEY=VALUE]...
    """

/// One target compiled for every architecture: its universal binary and
/// package products, and per architecture what a hosted test bundle needs.
private struct Compiled {
    let binary: URL
    let frameworks: [PackageFramework]
    let resourceBundles: [URL]
    let hosts: [String: HostBuild]
}

private func universalBinary(_ slices: [URL], named name: String, targetWork: URL) throws -> URL {
    guard slices.count > 1 else { return slices[0] }
    let merged = targetWork.appendingPathComponent("universal/\(name)")
    try FileManager.default.createDirectory(
        at: merged.deletingLastPathComponent(), withIntermediateDirectories: true)
    try run("lipo", ["-create"] + slices.map(\.path) + ["-output", merged.path])
    return merged
}

private func compileTarget(
    _ target: AppTarget,
    configuration: String,
    work: URL,
    toolchain: Toolchain,
    hosts: [String: HostBuild] = [:]
) throws -> Compiled {
    let archList = target.architectures.joined(separator: ", ")
    log("applebuild: \(target.name) \(configuration) for \(target.platform.rawValue) [\(archList)]")
    let targetWork = work.appendingPathComponent(target.name)
    var binaries: [URL] = []
    var builds: [PackageBuild] = []
    var built: [String: HostBuild] = [:]
    for arch in target.architectures {
        let archWork = targetWork.appendingPathComponent("\(target.platform.rawValue)-\(arch)")
        try FileManager.default.createDirectory(at: archWork, withIntermediateDirectories: true)
        var host: HostBuild?
        if target.host != nil {
            guard let slice = hosts[arch] else {
                throw BuildError("the host application was not built for \(arch)")
            }
            host = slice
        }
        let packages = try buildPackages(
            for: target, arch: arch, work: targetWork, toolchain: toolchain)
        builds.append(packages)
        let context = CompileContext(
            target: target, arch: arch, packages: packages, work: archWork, toolchain: toolchain,
            host: host)
        let binary = try compileApp(context)
        binaries.append(binary)
        built[arch] = HostBuild(
            executable: binary, modules: archWork.appendingPathComponent("Modules"))
    }

    var frameworks: [PackageFramework] = []
    for framework in builds[0].frameworks {
        let slices = try builds.map { build in
            guard let slice = build.frameworks.first(where: { $0.name == framework.name }) else {
                throw BuildError(
                    "framework \(framework.name) is missing from one architecture's package build"
                )
            }
            return slice.binary
        }
        let universal = try universalBinary(slices, named: framework.name, targetWork: targetWork)
        frameworks.append(
            PackageFramework(
                name: framework.name, binary: universal,
                bundleIdentifier: framework.bundleIdentifier))
    }
    return Compiled(
        binary: try universalBinary(
            binaries, named: binaries[0].lastPathComponent, targetWork: targetWork),
        frameworks: frameworks,
        resourceBundles: builds[0].resourceBundles, hosts: built)
}

do {
    var arguments = Array(CommandLine.arguments.dropFirst())
    func popOption(_ flag: String) throws -> String? {
        guard let index = arguments.firstIndex(of: flag) else { return nil }
        guard index + 1 < arguments.count else {
            throw BuildError("\(flag) needs a value\n\(usage)")
        }
        let optionValue = arguments[index + 1]
        arguments.removeSubrange(index...index + 1)
        return optionValue
    }
    guard let targetName = try popOption("--target") else { throw BuildError(usage) }
    let configuration = try popOption("--configuration") ?? "Release"
    let platform = try popOption("--platform").map { name in
        guard let parsed = Platform(rawValue: name) else {
            throw BuildError("unknown platform \(name)")
        }
        return parsed
    }
    let output = URL(fileURLWithPath: try popOption("--output") ?? "out")
    let compiledAssets = try popOption("--compiled-assets").map { URL(fileURLWithPath: $0) }
    var overrides: [String: String] = [:]
    while let setting = try popOption("--setting") {
        let parts = setting.split(separator: "=", maxSplits: 1).map(String.init)
        guard parts.count == 2 else {
            throw BuildError("--setting expects KEY=VALUE, got \(setting)")
        }
        overrides[parts[0]] = parts[1]
    }
    let work = URL(
        fileURLWithPath: try popOption("--work") ?? output.appendingPathComponent(".work").path)
    guard arguments.count == 1 else { throw BuildError(usage) }

    let spec = try ProjectSpec(path: URL(fileURLWithPath: arguments[0]))
    let target = try AppTarget(
        spec: spec, name: targetName, platform: platform, configuration: configuration,
        overrides: overrides)
    let toolchain = Toolchain()

    try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
    let bundle: URL
    if let hostName = target.host {
        let host = try AppTarget(
            spec: spec, name: hostName, platform: target.platform, configuration: configuration,
            overrides: overrides)
        let hostBuild = try compileTarget(
            host, configuration: configuration, work: work, toolchain: toolchain)
        let testBuild = try compileTarget(
            target, configuration: configuration, work: work, toolchain: toolchain,
            hosts: hostBuild.hosts)
        let staging = work.appendingPathComponent("\(target.name)/bundle")
        try FileManager.default.recreateDirectory(staging)
        let xctest = try assembleBundle(
            target,
            assembly: BundleAssembly(
                executable: testBuild.binary, frameworks: testBuild.frameworks,
                resourceBundles: testBuild.resourceBundles, compiledAssets: nil, output: staging,
                toolchain: toolchain))
        let dsym = staging.appendingPathComponent("\(xctest.lastPathComponent).dSYM")
        if FileManager.default.fileExists(atPath: dsym.path) {
            try FileManager.default.copyReplacing(
                dsym, to: output.appendingPathComponent(dsym.lastPathComponent))
        }
        bundle = try assembleBundle(
            host,
            assembly: BundleAssembly(
                executable: hostBuild.binary, frameworks: hostBuild.frameworks,
                resourceBundles: hostBuild.resourceBundles, compiledAssets: compiledAssets,
                output: output, toolchain: toolchain, plugIns: [xctest]))
    } else {
        let built = try compileTarget(
            target, configuration: configuration, work: work, toolchain: toolchain)
        bundle = try assembleBundle(
            target,
            assembly: BundleAssembly(
                executable: built.binary, frameworks: built.frameworks,
                resourceBundles: built.resourceBundles, compiledAssets: compiledAssets,
                output: output, toolchain: toolchain))
    }
    log("applebuild: built \(bundle.path)")
} catch {
    log("applebuild: error: \(error)")
    exit(1)
}
