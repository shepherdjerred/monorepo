/**
 * Shared helpers for OpenEBS ZFS LocalPV (`ZFSVolume` CR) maintenance scripts
 * targeting the production NVMe pool on `torvalds`.
 */
import { $ } from "bun";
import { z } from "zod";

export const TARGET_NODE = "torvalds";
export const TARGET_POOL = "zfspv-pool-nvme";
const NAMESPACE = "openebs";
const PLUGIN_CONTAINER = "openebs-zfs-plugin";
const READBACK_TIMEOUT_MS = 120_000;
const READBACK_INTERVAL_MS = 3000;

const ZfsVolumeSchema = z.object({
  metadata: z.object({
    name: z.string().min(1),
    deletionTimestamp: z.string().optional(),
  }),
  spec: z.object({
    ownerNodeID: z.string(),
    poolName: z.string(),
    volumeType: z.string(),
    compression: z.string().optional(),
    recordsize: z.string().optional(),
  }),
  status: z.object({ state: z.string().optional() }).optional(),
});
export type ZfsVolume = z.infer<typeof ZfsVolumeSchema>;
const ZfsVolumeListSchema = z.object({ items: z.array(ZfsVolumeSchema) });

const PersistentVolumeListSchema = z.object({
  items: z.array(
    z.object({
      metadata: z.object({ name: z.string() }),
      spec: z.object({
        claimRef: z
          .object({ namespace: z.string(), name: z.string() })
          .optional(),
      }),
      status: z.object({ phase: z.string().optional() }).optional(),
    }),
  ),
});

const PodListSchema = z.object({
  items: z.array(
    z.object({
      metadata: z.object({ name: z.string() }),
      status: z.object({ phase: z.string() }),
    }),
  ),
});

export type VolumeClaim = {
  namespace: string;
  name: string;
  phase?: string;
};

export function datasetName(volume: ZfsVolume): string {
  return `${volume.spec.poolName}/${volume.metadata.name}`;
}

export function inScope(volume: ZfsVolume): boolean {
  return (
    volume.spec.ownerNodeID === TARGET_NODE &&
    volume.spec.poolName === TARGET_POOL
  );
}

export function parseArguments(argv: readonly string[]): { apply: boolean } {
  const unknown = argv.filter((argument) => argument !== "--apply");
  if (unknown.length > 0) {
    throw new Error(
      `Unknown arguments: ${unknown.join(", ")}. Supported: --apply`,
    );
  }
  return { apply: argv.includes("--apply") };
}

/** Parses `zfs get -H -o name,value <property>` output. */
export function parseZfsGet(output: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of output.split("\n")) {
    if (line.trim() === "") continue;
    const [name, value, ...rest] = line.split("\t");
    if (name === undefined || value === undefined || rest.length > 0) {
      throw new Error(`Unexpected zfs get line: ${JSON.stringify(line)}`);
    }
    values.set(name, value);
  }
  return values;
}

async function kubectl(args: readonly string[]): Promise<string> {
  // Bun's shell escapes each array element as one argument.
  const result = await $`kubectl ${[...args]} < /dev/null`.quiet().nothrow();
  const stdout = result.stdout.toString();
  if (result.exitCode !== 0) {
    const detail = result.stderr.toString().trim() || stdout.trim();
    throw new Error(
      `kubectl ${args.join(" ")} exited ${String(result.exitCode)}: ${detail || "(no output)"}`,
    );
  }
  return stdout;
}

async function readVolumes(): Promise<ZfsVolume[]> {
  const output = await kubectl([
    "get",
    "zfsvolumes.zfs.openebs.io",
    "--namespace",
    NAMESPACE,
    "-o",
    "json",
  ]);
  return ZfsVolumeListSchema.parse(JSON.parse(output)).items;
}

async function nodePluginPod(): Promise<string> {
  const output = await kubectl([
    "get",
    "pods",
    "--namespace",
    NAMESPACE,
    "--selector",
    "app=openebs-zfs-node",
    "--field-selector",
    `spec.nodeName=${TARGET_NODE}`,
    "-o",
    "json",
  ]);
  const running = PodListSchema.parse(JSON.parse(output)).items.filter(
    (pod) => pod.status.phase === "Running",
  );
  const [pod, ...extra] = running;
  if (pod === undefined || extra.length > 0) {
    throw new Error(
      `Expected one running ZFS node plugin pod on ${TARGET_NODE}, found ${String(running.length)}`,
    );
  }
  return pod.metadata.name;
}

export async function readLiveZfsProperty(
  pod: string,
  property: "compression" | "recordsize",
  datasets: readonly string[],
): Promise<Map<string, string>> {
  if (datasets.length === 0) return new Map();
  const output = await kubectl([
    "exec",
    "--namespace",
    NAMESPACE,
    pod,
    "--container",
    PLUGIN_CONTAINER,
    "--",
    "zfs",
    "get",
    "-H",
    "-o",
    "name,value",
    property,
    ...datasets,
  ]);
  return parseZfsGet(output);
}

async function readVolumeClaims(): Promise<Map<string, VolumeClaim>> {
  const output = await kubectl(["get", "pv", "-o", "json"]);
  const claims = new Map<string, VolumeClaim>();
  for (const pv of PersistentVolumeListSchema.parse(JSON.parse(output)).items) {
    if (pv.spec.claimRef === undefined) continue;
    claims.set(pv.metadata.name, {
      namespace: pv.spec.claimRef.namespace,
      name: pv.spec.claimRef.name,
      ...(pv.status?.phase === undefined ? {} : { phase: pv.status.phase }),
    });
  }
  return claims;
}

export function formatVolumeClaim(claim: VolumeClaim | undefined): string {
  return claim === undefined ? "(unbound)" : `${claim.namespace}/${claim.name}`;
}

function patchVolumeSpecArgs(
  volume: ZfsVolume,
  specPatch: Record<string, string>,
  dryRun: boolean,
): string[] {
  return [
    "patch",
    "zfsvolumes.zfs.openebs.io",
    volume.metadata.name,
    "--namespace",
    NAMESPACE,
    "--type",
    "merge",
    "--patch",
    JSON.stringify({ spec: specPatch }),
    ...(dryRun ? ["--dry-run=server"] : []),
    "-o",
    "name",
  ];
}

export function datasetEligibilitySkipReason(
  volume: ZfsVolume,
): string | undefined {
  if (volume.metadata.deletionTimestamp !== undefined) return "being deleted";
  const state = volume.status?.state;
  if (state !== "Ready") return `state ${state ?? "unset"}, not Ready`;
  if (volume.spec.volumeType !== "DATASET") {
    return `volume type ${volume.spec.volumeType}`;
  }
  return undefined;
}

export async function loadClusterZfsState(): Promise<{
  volumes: ZfsVolume[];
  pod: string;
  claims: Map<string, VolumeClaim>;
}> {
  const [volumes, pod, claims] = await Promise.all([
    readVolumes(),
    nodePluginPod(),
    readVolumeClaims(),
  ]);
  return { volumes, pod, claims };
}

export async function applyPropertyPatches(options: {
  pod: string;
  property: "compression" | "recordsize";
  targetValue: string;
  label: string;
  candidates: readonly ZfsVolume[];
  apply: boolean;
  matches: (
    declared: string | undefined,
    actual: string | undefined,
  ) => boolean;
}): Promise<void> {
  for (const volume of options.candidates) {
    const output = await kubectl(
      patchVolumeSpecArgs(
        volume,
        { [options.property]: options.targetValue },
        !options.apply,
      ),
    );
    console.log(
      `${options.apply ? "patched" : "dry-run ok"}: ${output.trim()}`,
    );
  }
  if (!options.apply) {
    console.log("Dry run complete; nothing changed. Re-run with --apply.");
    return;
  }

  const pending = await readBackZfsProperty({
    pod: options.pod,
    property: options.property,
    candidates: options.candidates,
    matches: options.matches,
  });
  if (pending.length > 0) {
    throw new Error(
      `Read-back did not show ${options.label} for ${String(pending.length)} dataset(s):\n${pending.join("\n")}`,
    );
  }
  console.log(
    `Read back ${options.label} on ${String(options.candidates.length)} dataset(s), in both the CR and zfs get.`,
  );
}

async function readBackZfsProperty(options: {
  pod: string;
  property: "compression" | "recordsize";
  candidates: readonly ZfsVolume[];
  matches: (
    declared: string | undefined,
    actual: string | undefined,
  ) => boolean;
}): Promise<string[]> {
  const deadline = Date.now() + READBACK_TIMEOUT_MS;
  for (;;) {
    const current = await readVolumes();
    const volumes = new Map(
      current.map((volume) => [volume.metadata.name, volume]),
    );
    const live = await readLiveZfsProperty(
      options.pod,
      options.property,
      options.candidates.map((volume) => datasetName(volume)),
    );
    const pending = options.candidates.flatMap((volume) => {
      const declared = volumes.get(volume.metadata.name)?.spec[
        options.property
      ];
      const actual = live.get(datasetName(volume));
      return options.matches(declared, actual)
        ? []
        : [
            `${datasetName(volume)}: CR ${declared ?? "unset"}, dataset ${actual ?? "missing"}`,
          ];
    });
    if (pending.length === 0 || Date.now() >= deadline) return pending;
    await Bun.sleep(READBACK_INTERVAL_MS);
  }
}
