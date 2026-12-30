import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseAllDocuments, stringify } from "yaml";
import { z } from "zod";
import { parseVersionCatalog } from "@shepherdjerred/version-catalog";
import rawVersionCatalog from "@shepherdjerred/version-catalog/catalog.json";
import { canonicalJson } from "#scripts/canonical-json.ts";
import promotionPolicy from "./seccomp/promotion-policy.json";
import { nativeTalosRunner } from "./talos-runner.ts";

/** Content key for a promotion seccomp profile (AI-1485 deduplication). */
export function promotionProfileContentKey(profile: {
  readonly baselineSha256: string;
  readonly capabilities: readonly string[];
  readonly delta: readonly unknown[];
}): string {
  return canonicalJson({
    baselineSha256: profile.baselineSha256,
    capabilities: profile.capabilities,
    delta: profile.delta,
  });
}

export const PROMOTION_PROFILES = promotionPolicy.profiles.map((p) => ({
  profileName: p.profileName,
  patch: p.patch,
  baselineSha256: p.baselineSha256,
  contentKey: promotionProfileContentKey(p),
}));
const OWNED_PROFILE_NAMES = new Set(
  PROMOTION_PROFILES.map((p) => p.profileName),
);
if (
  OWNED_PROFILE_NAMES.size !== PROMOTION_PROFILES.length ||
  !OWNED_PROFILE_NAMES.has(promotionPolicy.selected)
) {
  throw new Error("Promotion policy profile names are not unique and selected");
}
if (
  new Set(PROMOTION_PROFILES.map((p) => p.contentKey)).size !==
  PROMOTION_PROFILES.length
) {
  throw new Error(
    "Promotion policy contains duplicate profiles with identical baselineSha256 and delta; reuse the existing profile instead of minting a duplicate",
  );
}

const ObjectSchema = z.record(z.string(), z.unknown());

export type TalosRunner = (
  args: readonly string[],
  input?: string,
) => Promise<string>;

function object(value: unknown): Record<string, unknown> {
  const parsed = ObjectSchema.safeParse(value);
  if (!parsed.success) throw new Error("Invalid Talos configuration object");
  return parsed.data;
}

export function parseMachineConfig(text: string): Record<string, unknown>[] {
  const documents = parseAllDocuments(text, { uniqueKeys: true });
  if (
    documents.length === 0 ||
    documents.some((doc) => doc.errors.length > 0)
  ) {
    // YAML errors can quote credential-bearing source lines.
    throw new Error("Invalid Talos configuration YAML; source withheld");
  }
  return documents.map((document) => object(document.toJSON()));
}

function machineDocument(documents: Record<string, unknown>[]) {
  const matches = documents.filter((d) => d["version"] === "v1alpha1");
  if (matches.length !== 1 || matches[0] === undefined)
    throw new Error("Expected exactly one v1alpha1 Talos machine document");
  return matches[0];
}
const catalog = parseVersionCatalog(rawVersionCatalog);
const torvaldsSourceRoot = new URL("torvalds/patches/", import.meta.url);
const liskovSourceRoot = new URL("liskov/patches/", import.meta.url);

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function version(name: string): string {
  const entry = catalog.entries.find((candidate) => candidate.name === name);
  if (entry === undefined)
    throw new Error(`Missing version catalog entry ${name}`);
  return entry.value;
}

function publicPatch(name: string, root: URL = torvaldsSourceRoot): string {
  return fileURLToPath(new URL(`${name}.yaml`, root));
}

export const TORVALDS_SOURCE_PATCHES: readonly string[] = [
  "scheduling",
  "certsans",
  "apiserver",
  "etcd-metrics",
  "flannel-network-policies",
  "pod-network",
  "image",
  "image-verification",
  "dns",
  "kubelet",
  "sysctls",
  ...PROMOTION_PROFILES.map((profile) => profile.patch),
  "watchdog",
  "zfs",
  "interface",
];

export const LISKOV_SOURCE_PATCHES = [
  "certsans",
  "ci-ram-pool-volume",
  "image",
  "image-verification",
  "kubelet",
  "sysctls",
  "watchdog",
] as const;

async function validateNodeSource(
  options: {
    readonly outputType: "controlplane" | "worker";
    readonly patches: readonly string[];
    readonly root: URL;
  },
  runner: TalosRunner,
) {
  const talosVersion = version("siderolabs/talos");
  const args = [
    "gen",
    "config",
    "torvalds",
    "https://192.168.1.81:6443",
    "--talos-version",
    `v${talosVersion}`,
    "--kubernetes-version",
    version("kubernetes/kubernetes").replace(/^v/u, ""),
    "--output-types",
    options.outputType,
    "--output",
    "-",
    "--with-docs=false",
    "--with-examples=false",
    ...options.patches.flatMap((p) => [
      "--config-patch",
      `@${publicPatch(p, options.root)}`,
    ]),
    "--config-patch",
    stringify({
      apiVersion: "v1alpha1",
      kind: "ExtensionServiceConfig",
      name: "tailscale",
      environment: ["TS_AUTHKEY=synthetic-fixture-not-a-credential"],
    }),
  ];
  const config = await runner(args);
  await runner(
    ["validate", "--config", "/dev/stdin", "--mode", "metal"],
    config,
  );
  const documents = parseMachineConfig(config);
  const kernel = object(
    object(machineDocument(documents)["machine"])["kernel"],
  );
  const modules = z.array(ObjectSchema).safeParse(kernel["modules"]);
  if (!modules.success)
    throw new Error("Generated Talos kernel module list is invalid");
  const moduleNames = modules.data.map((m) => m["name"]);
  if (new Set(moduleNames).size !== moduleNames.length)
    throw new Error(
      "Generated Talos kernel module list contains duplicate declarations",
    );
  return { talosVersion, documents, moduleNames };
}

/** Entire source graph, real generator and validator, synthetic credentials only. */
export async function validateTorvaldsSource(
  runner: TalosRunner = nativeTalosRunner(),
) {
  const { talosVersion, documents, moduleNames } = await validateNodeSource(
    {
      outputType: "controlplane",
      patches: TORVALDS_SOURCE_PATCHES,
      root: torvaldsSourceRoot,
    },
    runner,
  );
  const generatedProfiles = profiles(
    object(machineDocument(documents)["machine"]),
  ).map((profile) => profile["name"]);
  const expectedNames = PROMOTION_PROFILES.map((p) => p.profileName);
  if (canonicalJson(generatedProfiles) !== canonicalJson(expectedNames))
    throw new Error(
      "Generated Talos seccomp profiles differ from the declared promotion profiles",
    );
  return {
    validated: true,
    talosVersion,
    patches: TORVALDS_SOURCE_PATCHES,
    seccompProfiles: generatedProfiles,
    documentCount: documents.length,
    kernelModules: moduleNames,
    credentials: "synthetic-in-memory-only",
  };
}

/** Entire liskov worker source graph, real generator and validator, synthetic credentials only. */
export async function validateLiskovSource(
  runner: TalosRunner = nativeTalosRunner(),
) {
  const { talosVersion, documents, moduleNames } = await validateNodeSource(
    {
      outputType: "worker",
      patches: LISKOV_SOURCE_PATCHES,
      root: liskovSourceRoot,
    },
    runner,
  );
  return {
    validated: true,
    talosVersion,
    patches: LISKOV_SOURCE_PATCHES,
    documentCount: documents.length,
    kernelModules: moduleNames,
    credentials: "synthetic-in-memory-only",
  };
}

function profiles(machine: Record<string, unknown>): Record<string, unknown>[] {
  const value = machine["seccompProfiles"];
  if (value === undefined) return [];
  if (!Array.isArray(value))
    throw new TypeError("Invalid Talos seccomp profile list");
  return value.map((entry: unknown) => object(entry));
}

function isOwnedProfile(profile: Record<string, unknown>) {
  return (
    typeof profile["name"] === "string" &&
    OWNED_PROFILE_NAMES.has(profile["name"])
  );
}

async function declaredProfile(profileName: string, patch: string) {
  const document = parseMachineConfig(
    await Bun.file(publicPatch(patch)).text(),
  );
  const declared = profiles(object(document[0]?.["machine"]));
  const profile = declared[0];
  if (
    document.length !== 1 ||
    declared.length !== 1 ||
    profile?.["name"] !== profileName
  )
    throw new Error("Expected exactly the declared promotion seccomp profile");
  return profile;
}

function withoutOwnedPolicy(documents: Record<string, unknown>[]) {
  const copy = structuredClone(documents);
  const machine = object(machineDocument(copy)["machine"]);
  const sysctls = object(machine["sysctls"] ?? {});
  delete sysctls["user.max_user_namespaces"];
  if (Object.keys(sysctls).length === 0) delete machine["sysctls"];
  else machine["sysctls"] = sysctls;
  const retained = profiles(machine).filter((p) => !isOwnedProfile(p));
  if (retained.length === 0) delete machine["seccompProfiles"];
  else machine["seccompProfiles"] = retained;
  machineDocument(copy)["machine"] = machine;
  return canonicalJson(copy);
}

export function assertOnlySandboxPolicyChanged(before: string, after: string) {
  const prior = withoutOwnedPolicy(parseMachineConfig(before));
  if (prior !== withoutOwnedPolicy(parseMachineConfig(after)))
    throw new Error(
      "Talos update changed configuration outside the sandbox policy allowlist",
    );
  return hash(prior);
}

/**
 * Prepares full-config bytes for the operator's authenticated stdin apply.
 * Never regenerates live credentials/defaults or performs a live operation.
 */
export async function prepareTorvaldsSandboxUpdate(
  current: string,
  runner: TalosRunner = nativeTalosRunner(),
) {
  const sysctlPatch = parseMachineConfig(
    await Bun.file(publicPatch("sysctls")).text(),
  );
  const declaredQuota = object(object(sysctlPatch[0]?.["machine"])["sysctls"])[
    "user.max_user_namespaces"
  ];
  if (declaredQuota !== "128")
    throw new Error("Unexpected declared sandbox namespace quota");
  const declaredProfiles = await Promise.all(
    PROMOTION_PROFILES.map(async ({ profileName, patch }) => ({
      profileName,
      entry: await declaredProfile(profileName, patch),
    })),
  );
  const documents = parseMachineConfig(current);
  const document = machineDocument(documents);
  const machine = object(document["machine"]);
  const sysctls = object(machine["sysctls"] ?? {});
  const currentQuota = sysctls["user.max_user_namespaces"];
  if (
    currentQuota !== undefined &&
    currentQuota !== "0" &&
    currentQuota !== "128"
  )
    throw new Error(
      "Current namespace quota is outside the approved absent/0/128 transition",
    );
  sysctls["user.max_user_namespaces"] = declaredQuota;
  machine["sysctls"] = sysctls;
  // Installed profiles keep their position; missing ones append in policy order.
  const updatedProfiles = profiles(machine);
  for (const { profileName, entry } of declaredProfiles) {
    const matches = updatedProfiles.filter(
      (profile) => profile["name"] === profileName,
    );
    if (matches.length > 1)
      throw new Error("Duplicate promotion seccomp profiles in current config");
    if (matches[0] === undefined) updatedProfiles.push(entry);
    else if (canonicalJson(matches[0]) !== canonicalJson(entry)) {
      throw new Error(
        "Existing versioned promotion seccomp profile differs from the declared immutable profile",
      );
    }
  }
  machine["seccompProfiles"] = updatedProfiles;
  document["machine"] = machine;
  const config = documents.map((entry) => stringify(entry)).join("---\n");
  const unchangedConfigSha256 = assertOnlySandboxPolicyChanged(current, config);
  await runner(
    ["validate", "--config", "/dev/stdin", "--mode", "metal"],
    config,
  );
  return {
    config,
    evidence: {
      validated: true,
      beforeSha256: hash(current),
      afterSha256: hash(config),
      unchangedConfigSha256,
      quota: declaredQuota,
      selectedProfileName: promotionPolicy.selected,
      profiles: declaredProfiles.map(({ profileName, entry }) => ({
        profileName,
        profileSha256: hash(canonicalJson(entry["value"])),
      })),
      changedPaths: [
        "machine.sysctls.user.max_user_namespaces",
        ...PROMOTION_PROFILES.map(
          ({ profileName }) => `machine.seccompProfiles[name=${profileName}]`,
        ),
      ],
    },
  };
}

if (import.meta.main) {
  try {
    const [mode = "validate-source", ...rest] = Bun.argv.slice(2);
    const exe =
      rest.length === 2 && rest[0] === "--talosctl" ? rest[1] : undefined;
    if (
      (exe === undefined && rest.length > 0) ||
      !["validate-source", "plan-update"].includes(mode)
    )
      throw new Error(
        "Usage: machine-config.ts [validate-source|plan-update] [--talosctl <path>]",
      );
    const runner = nativeTalosRunner(exe);
    const [torvalds, liskov] =
      mode === "validate-source"
        ? await Promise.all([
            validateTorvaldsSource(runner),
            validateLiskovSource(runner),
          ])
        : [undefined, undefined];
    const result =
      mode === "validate-source"
        ? { validated: true, torvalds, liskov }
        : await prepareTorvaldsSandboxUpdate(await Bun.stdin.text(), runner);
    console.log(
      JSON.stringify("evidence" in result ? result.evidence : result, null, 2),
    );
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.message
        : "Talos configuration operation failed",
    );
    process.exitCode = 1;
  }
}
