import type { CiStep } from "#src/pipeline/model.ts";
import { LIGHT_TIER } from "#src/pipeline/tiers.ts";
import { GLOBAL_SELECTOR_INPUTS } from "#src/pipeline/inputs.ts";

/**
 * Native macOS lanes.
 *
 * Swift, Xcode, and the signed UI tests cannot run in a Linux container, so
 * these are the only steps that leave the cluster. They run on the Mac through
 * Woodpecker's local backend, which executes commands directly on the host as
 * the logged-in user -- no container, no isolation.
 *
 * The mitigations for that trust boundary:
 *
 * - They never run for fork pull requests. Woodpecker enforces this at the
 *   repository level ("Approvals for forked repositories", plus `ignore_forks`
 *   on this repo), rather than a guard on each step.
 * - They hold no credentials. There is no pod, so there are no Kubernetes
 *   secret grants, and nothing here needs one.
 * - They are globally serialized: one Mac, one job at a time.
 *
 * Woodpecker queues the workflow itself, and the pipeline timeout bounds how
 * long a native job can sit unclaimed.
 */

/** Selects the Mac agent; the Linux agents do not carry this label. */
const MACOS_AGENT = { platform: "darwin/arm64" } as const;

/** One Mac means one native job at a time, across every build. */
const MACOS_SERIAL = { limit: 1, group: "macos-native" } as const;

/**
 * What every native lane runs on besides its own package: the host toolchain
 * pins, the host provisioning, and the scripts that validate and install into
 * it. Mirrors `nativeInfrastructurePaths` in
 * `ci/scripts/macos/macos-native-selection.ts`.
 */
const NATIVE_INFRASTRUCTURE = [
  ".mise.toml",
  "mise.lock",
  ".xcode-version",
  "ci/scripts/bun-install.sh",
  "ci/scripts/macos-native-env.sh",
  "ci/scripts/macos/**",
  "ci/scripts/toolchain.test.sh",
  "packages/homelab/mac-ci/**",
] as const;

/**
 * Where a failed UI run's result bundles are kept, on the Mac itself.
 *
 * This lane holds no credentials -- there is no pod to carry a grant, so no
 * artifact upload -- and the local backend deletes its
 * workspace when the workflow ends, so the bundles are copied out to a fixed
 * host directory instead and pruned after two weeks.
 */
const XCRESULT_EVIDENCE = [
  "if ! bun --no-install run --cwd packages/tasknotes-macos mac:e2e:ci; then",
  // The local backend isolates HOME per job; macos-native-env.sh exports the
  // persistent account home so bundles survive workspace cleanup.
  '  evidence_root="$MACOS_CI_HOST_HOME/.woodpecker/evidence"',
  '  mkdir -p "$evidence_root"',
  "  find \"$evidence_root\" -mindepth 1 -maxdepth 1 -type d -name 'tasknotes-*' -mtime +14 -exec rm -rf {} +",
  "  shopt -s nullglob",
  "  results=(packages/tasknotes-macos/.build/xcode/Logs/Test/*.xcresult)",
  '  if [ "${#results[@]}" -gt 0 ]; then',
  '    evidence="$evidence_root/tasknotes-$CI_PIPELINE_NUMBER"',
  '    mkdir -p "$evidence"',
  '    cp -R "${results[@]}" "$evidence"/',
  '    echo "UI test result bundles kept on the Mac at $evidence" >&2',
  "  else",
  '    echo "UI tests failed before writing a result bundle" >&2',
  "  fi",
  "  exit 1",
  "fi",
] as const;

type MacosLane = {
  readonly key: string;
  readonly label: string;
  readonly timeoutMinutes: number;
  readonly commands: readonly string[];
  readonly changed: readonly string[];
};

const LANES: readonly MacosLane[] = [
  {
    key: "errors-swift-native",
    label: "errors-swift Swift tests",
    timeoutMinutes: 15,
    commands: ["bun --no-install run --cwd packages/errors-swift mac:verify"],
    changed: [
      "packages/bugsink-config/contracts/scrub-cases.json",
      "packages/errors-swift/**",
      "packages/swift-config/**",
    ],
  },
  {
    key: "hkctl-native",
    label: "hkctl Swift tests",
    timeoutMinutes: 20,
    commands: ["bun --no-install run --cwd packages/hkctl mac:test"],
    changed: ["packages/hkctl/**"],
  },
  {
    key: "machine-vitals-native",
    label: "Machine Vitals macOS",
    timeoutMinutes: 20,
    commands: [
      "bun --no-install run --cwd packages/macos-machine-vitals verify:macos",
    ],
    changed: ["packages/macos-machine-vitals/**"],
  },
  {
    key: "tasknotes-native",
    label: "TaskNotes macOS",
    timeoutMinutes: 90,
    commands: [
      'export TASKNOTES_CI_RUN_ID="woodpecker-${CI_PIPELINE_NUMBER}"',
      'cleanup_tasknotes_servers() { bun --no-install ci/scripts/macos/cleanup-tasknotes-test-servers.ts "$TASKNOTES_CI_RUN_ID"; }',
      "cleanup_tasknotes_servers",
      "trap cleanup_tasknotes_servers EXIT INT TERM",
      // The preflight prints the SHA-1 of the Apple Development identity the
      // signed UI tests must use.
      'TASKNOTES_UITEST_IDENTITY="$(bun --no-install ci/scripts/macos/macos-native-preflight.ts tasknotes)"',
      "export TASKNOTES_UITEST_IDENTITY",
      // The UI tests drive a real tasknotes-server.
      "ci/scripts/bun-install.sh --frozen-lockfile --filter tasknotes-server",
      "bun --no-install run --cwd packages/tasknotes-macos mac:verify",
      "bun --no-install run --cwd packages/tasknotes-macos mac:analyze",
      ...XCRESULT_EVIDENCE,
    ],
    changed: [
      "bun.lock",
      "bunfig.toml",
      "package.json",
      "patches/**",
      "packages/facet-protocol/**",
      "packages/swift-config/**",
      "packages/tasknotes-macos/**",
      "packages/tasknotes-server/**",
    ],
  },
  {
    key: "facet-ios-simulator",
    label: "Facet iOS Simulator Build",
    timeoutMinutes: 45,
    commands: [
      "bun --no-install run --cwd packages/tasks-for-obsidian check:ios-native-deps",
      "bun --no-install run --cwd packages/tasks-for-obsidian lint:swift",
      "bun --no-install run --cwd packages/tasks-for-obsidian format:swift:check",
      "xcodebuild -onlyUsePackageVersionsFromResolvedFile -project packages/tasks-for-obsidian/ios/TasksForObsidian.xcodeproj -scheme TasksForObsidian -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build-for-testing",
    ],
    changed: [
      "bun.lock",
      "bunfig.toml",
      "package.json",
      "patches/**",
      "packages/facet-protocol/**",
      "packages/swift-config/**",
      "packages/tasknotes-macos/**",
      "packages/tasks-for-obsidian/**",
    ],
  },
];

export function macosSteps(): CiStep[] {
  return LANES.map((lane) => ({
    key: lane.key,
    label: lane.label,
    backend: "local",
    // The local backend treats `image` as the shell to run commands in.
    image: "bash",
    agentLabels: MACOS_AGENT,
    commands: [
      // Validates the pre-provisioned host against .mise.toml and
      // .xcode-version. Native jobs never install or upgrade host tools.
      ". ci/scripts/macos-native-env.sh",
      ...lane.commands,
    ],
    // Native lanes gate on the Linux verify so a Swift host is never occupied
    // by a branch that does not even typecheck.
    dependsOn: ["verify"],
    timeoutMinutes: lane.timeoutMinutes,
    // Unused on the local backend -- no pod is created -- but the model
    // requires a tier, and LIGHT is the honest description of the cluster
    // resources this consumes: none.
    resources: LIGHT_TIER,
    concurrency: MACOS_SERIAL,
    changed: {
      include: [
        ...GLOBAL_SELECTOR_INPUTS,
        ...NATIVE_INFRASTRUCTURE,
        ...lane.changed,
      ],
    },
  }));
}
