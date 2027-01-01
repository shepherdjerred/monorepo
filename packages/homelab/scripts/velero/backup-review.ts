import { z } from "zod";

export const Version = z.object({
  Key: z.string().min(1),
  VersionId: z
    .string()
    .min(1)
    .refine((id) => id !== "null"),
  Size: z.number().int().nonnegative(),
  LastModified: z.iso.datetime({ offset: true }),
  IsLatest: z.boolean(),
  ETag: z.string().min(1),
});
export type Version = z.infer<typeof Version>;

const guid = z.string().regex(/^(?:0|[1-9]\d*)$/u);
const Chain = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  key: z.string(),
  volume: z.string(),
  backup: z.string(),
  bytes: z.number().int().positive(),
  toGuid: guid.refine((value) => value !== "0"),
  fromGuid: guid,
  parentKey: z.string().optional(),
  schedule: z.string().optional(),
  encryption: z.string().optional(),
  integrity: z.string().optional(),
});

export type Roots = {
  backups: Set<string>;
  snapshots: Set<string>;
  volumes: Map<string, string>;
  busy: boolean;
};

const scheduled = /^(?:6hourly|daily|weekly|monthly)-backup-v2-\d{14}$/u;
const volumeName = /pvc-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/u;

export function isStream(key: string) {
  return (
    key.startsWith("zfspv-") &&
    !key.startsWith("zfspv-age/expiry/v1/") &&
    !key.endsWith(".chain.json") &&
    !key.endsWith(".zfsvol")
  );
}

function supportedFormat(
  chain: z.infer<typeof Chain>,
  prefix: string,
  schedule: string,
) {
  return (
    chain.version === 1 ||
    (prefix === "zfspv-age" &&
      chain.schedule === schedule &&
      chain.encryption === "age" &&
      chain.integrity === "age-v1")
  );
}

function parseStream(file: Version, metadata: unknown) {
  const [prefix, , backup] = file.Key.split("/");
  const volume = volumeName.exec(file.Key)?.[0];
  if (
    volume === undefined ||
    prefix === undefined ||
    backup === undefined ||
    backup.length === 0
  )
    throw new Error("Unknown ZFS object identity");
  const schedule = backup.slice(0, -15);
  const expected =
    prefix +
    "/backups/" +
    backup +
    "/torvalds/zfs/-" +
    schedule +
    "-" +
    volume +
    "-" +
    backup;
  const parsed = Chain.safeParse(metadata);
  const chain = parsed.data;
  const valid =
    chain &&
    file.Key === expected &&
    scheduled.test(backup) &&
    chain.key === file.Key &&
    chain.volume === volume &&
    chain.backup === backup &&
    chain.bytes === file.Size &&
    supportedFormat(chain, prefix, schedule);
  return {
    file,
    volume,
    backup,
    schedule,
    prefix,
    chain: valid === true ? chain : undefined,
  };
}
type Stream = ReturnType<typeof parseStream>;

function visitChain(
  start: Stream,
  byGuid: Map<string, Stream>,
  direct: boolean,
  reasons: Map<string, string>,
) {
  const visited = new Set<string>();
  let row = start;
  for (;;) {
    const chain = row.chain;
    if (!chain || visited.has(chain.toGuid)) return false;
    visited.add(chain.toGuid);
    if (chain.fromGuid === "0") {
      if (chain.parentKey !== undefined) return false;
      break;
    }
    const parent = byGuid.get(chain.fromGuid);
    if (
      !parent ||
      (chain.version === 2
        ? parent.file.Key !== chain.parentKey
        : parent.schedule !== row.schedule)
    )
      return false;
    if (direct && !reasons.has(parent.file.Key))
      reasons.set(parent.file.Key, "required-ancestor");
    row = parent;
  }
  return true;
}

function classifyFamily(streams: Stream[], roots: Roots) {
  const reasons = new Map<string, string>();
  const byGuid = new Map<string, Stream>();
  for (const row of streams) {
    const { chain } = row;
    if (!chain || byGuid.has(chain.toGuid)) return null;
    byGuid.set(chain.toGuid, row);
  }

  // Verify even the unreferenced components. A broken or ambiguous graph
  // puts this entire volume and location on hold. Never infer expiry from age.
  for (const start of streams) {
    const direct =
      roots.backups.has(start.backup) ||
      roots.snapshots.has(start.volume + "/" + start.backup);
    if (direct) reasons.set(start.file.Key, "retained-root");
    if (!visitChain(start, byGuid, direct, reasons)) return null;
  }
  return reasons;
}

function disposition(
  key: string,
  reasons: Map<string, string> | null,
  claim: string | null,
  scope: { busy: boolean; current: Set<string> },
) {
  if (!reasons) return "hold-unresolved-chain";
  if (claim === null) return "hold-unknown-volume";
  if (scope.busy) return "hold-active-operation";
  if (
    !scope.current.has(key + ".zfsvol") ||
    !scope.current.has(key + ".chain.json")
  )
    return "hold-missing-sidecar";
  return reasons.get(key) ?? "review-unreferenced";
}

export function reviewZfs(
  files: Version[],
  metadata: Map<string, unknown>,
  roots: Roots,
) {
  const current = new Set(files.filter((f) => f.IsLatest).map((f) => f.Key));
  const catalog = new Set(roots.backups);
  const families = new Map<string, Stream[]>();
  for (const file of files) {
    if (!file.IsLatest) continue;
    const name = /^torvalds\/.*?backups\/([^/]+-\d{14})\//u.exec(file.Key)?.[1];
    if (name !== undefined) catalog.add(name);
    if (!isStream(file.Key)) continue;
    const row = parseStream(file, metadata.get(file.Key));
    const family = row.volume + "/" + row.prefix;
    const group = families.get(family) ?? [];
    group.push(row);
    families.set(family, group);
  }
  const result = new Map<
    string,
    {
      reason: string;
      volume: string;
      claim: string | null;
      backup: string;
      fromGuid?: string;
      toGuid?: string;
    }
  >();
  for (const group of families.values()) {
    const reasons = classifyFamily(group, { ...roots, backups: catalog });
    for (const row of group) {
      const key = row.file.Key;
      const claim = roots.volumes.get(row.volume) ?? null;
      const reason = disposition(key, reasons, claim, {
        busy: roots.busy,
        current,
      });
      for (const suffix of ["", ".zfsvol", ".chain.json"]) {
        result.set(key + suffix, {
          reason,
          claim,
          volume: row.volume,
          backup: row.backup,
          ...(row.chain && {
            fromGuid: row.chain.fromGuid,
            toGuid: row.chain.toGuid,
          }),
        });
      }
    }
  }
  return files.map((file) => ({
    ...file,
    bucket: "sjerred-velero",
    ...(file.IsLatest
      ? (result.get(file.Key) ?? { reason: "retain-catalog-or-unpaired" })
      : { reason: "await-lifecycle" }),
  }));
}

// A provider can mark two versions (or a marker and a version) current
// across page boundaries. Those names are never safe to act on.
export function ambiguousKeys(rows: Pick<Version, "Key" | "IsLatest">[]) {
  const heads = new Map<string, number>();
  for (const row of rows) {
    heads.set(row.Key, (heads.get(row.Key) ?? 0) + Number(row.IsLatest));
  }
  return new Set(
    [...heads].filter(([, count]) => count !== 1).map(([key]) => key),
  );
}

export function reviewSite(
  file: Version,
  sources: ReadonlyMap<string, string[]>,
  ambiguous: ReadonlySet<string> = new Set(),
) {
  const row = { ...file, bucket: "seaweedfs-backups" };
  if (ambiguous.has(file.Key))
    return { ...row, reason: "hold-ambiguous-version" };
  if (!file.IsLatest) return { ...row, reason: "await-lifecycle" };
  const path =
    /^crypt\/delivery-artifacts\/(sites\/[^/]+\/[a-f0-9]{64}\.tar(?:\.zst)?)\.bin$/u.exec(
      file.Key,
    )?.[1];
  const revisions = path === undefined ? undefined : sources.get(path);
  return revisions !== undefined && revisions.length > 0
    ? { ...row, reason: "review-rebuildable-site", revisions }
    : { ...row, reason: "hold-no-source-or-staging" };
}
