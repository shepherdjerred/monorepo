import type { RenovateTarget } from "@shepherdjerred/ops-model/renovate-ranking.ts";

const MANUAL_REASON =
  "This update requires coordinated manual artifacts or verification. It is a reminder only.";

const MANUAL_FILES = new Set([
  "packages/ops-model/src/forum-bundle-policy.json",
  "packages/the-storm/server/plugins.json",
  "packages/glitter-boys-launcher/catalog.json",
  "packages/media/scripts/regex-oracle/RegexOracle.csproj",
  "ci/scripts/swiftlint/pins.json",
]);

const MANUAL_PACKAGES = new Set([
  "unmined/unmined-cli",
  "bluemap/archive-cli",
  "woodpecker-ci/plugin-git",
  "woodpeckerci/plugin-git",
  "dotnet-sdk",
  "jdx/mise",
  "wine-mirror/wine",
  "winehq-stable",
  "rust-lang/rustup",
  "rust-cross/cargo-xwin",
  "Winetricks/winetricks",
  "ryanoasis/nerd-fonts",
  "realm/SwiftLint",
  "ffsubsync",
  "git-ecosystem/git-credential-manager",
  "sublimehq/package_control",
  "Homebrew/install",
]);

const LIVE_CLUSTER_UPGRADE_PACKAGES = new Set([
  "siderolabs/talos",
  "siderolabs/kubelet",
  "siderolabs/installer-liskov",
  "siderolabs/installer-torvalds",
  "ghcr.io/siderolabs/installer",
  "kubernetes/kubernetes",
]);

export function platformVerificationReason(
  lookupName: string,
  target: Pick<RenovateTarget, "packageName" | "filePath">,
): string | null {
  if (
    LIVE_CLUSTER_UPGRADE_PACKAGES.has(lookupName) ||
    LIVE_CLUSTER_UPGRADE_PACKAGES.has(target.packageName)
  ) {
    return "Talos and Kubernetes require the coordinated live cluster upgrade procedure.";
  }
  if (
    lookupName.startsWith("shepherdjerred/") &&
    lookupName.endsWith("/prod")
  ) {
    return "First-party production promotion requires the owning release procedure.";
  }
  if (lookupName === "gpui-kit" || lookupName.startsWith("gpui-pre")) {
    return "Scout Desktop GPUI needs a separate PR and the required Windows interaction check.";
  }
  if (
    lookupName === "Microsoft.WindowsAppSDK" ||
    lookupName === "Microsoft.Windows.SDK.BuildTools"
  ) {
    return "The Windows App SDK requires a native Windows build and packaging check.";
  }
  return target.filePath.startsWith(".github/workflows/")
    ? "GitHub workflow changes require a publisher with workflow permissions."
    : null;
}

export function manualOnlyReason(
  target: Pick<
    RenovateTarget,
    "datasource" | "filePath" | "packageName" | "lookupName"
  >,
): string | undefined {
  if (
    target.datasource === "custom.xenforo" ||
    target.datasource === "custom.xenforo-security" ||
    target.datasource?.startsWith("custom.storm-") === true ||
    (target.datasource === "custom.modrinth" &&
      target.packageName.startsWith("the-storm/")) ||
    MANUAL_FILES.has(target.filePath) ||
    MANUAL_PACKAGES.has(target.packageName) ||
    (target.lookupName !== undefined &&
      MANUAL_PACKAGES.has(target.lookupName)) ||
    (target.packageName === "docker.io/library/swift" &&
      [
        "packages/version-catalog/src/catalog.json",
        "ci/ci-image/Dockerfile",
      ].includes(target.filePath)) ||
    (target.packageName === "argo-cd" && target.datasource === "helm")
  )
    return MANUAL_REASON;
  return undefined;
}

export function hasManualOnlyTarget(candidate: {
  targets: readonly Pick<
    RenovateTarget,
    "datasource" | "filePath" | "packageName" | "lookupName"
  >[];
}): boolean {
  return candidate.targets.some(
    (target) => manualOnlyReason(target) !== undefined,
  );
}
