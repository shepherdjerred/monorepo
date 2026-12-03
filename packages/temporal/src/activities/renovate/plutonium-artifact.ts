import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  compareRankedRenovateUpdates,
  type RankedRenovateUpdate,
  type RenovateRankingSnapshot,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { candidateId } from "./ranking-report.ts";

const CATALOG = "packages/glitter-boys-launcher/catalog.json";
const UPDATER = "https://cdn.plutonium.pw/updater/plutonium.exe";
const MAX_BYTES = 64 * 1024 * 1024;
export const PLUTONIUM_UNAVAILABLE_WARNING =
  "The Plutonium updater artifact digest check failed; its pinned file could not be verified.";
type ArtifactFetch = (url: string, init: RequestInit) => Promise<Response>;
type ArtifactFingerprint = { bytes: number; sha256: string };
const CatalogSchema = z.object({
  plutonium: z.object({
    url: z.literal(UPDATER),
    bytes: z.number().int().positive(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  }),
});

export type ArtifactCheck =
  | { status: "matched" }
  | { status: "changed"; candidate: RankedRenovateUpdate }
  | { status: "unavailable"; warning: string; pinned: ArtifactFingerprint };

export function mergeArtifactCheck(
  snapshot: RenovateRankingSnapshot,
  result: ArtifactCheck,
): RenovateRankingSnapshot {
  if (result.status === "matched") return snapshot;
  if (result.status === "unavailable")
    return {
      ...snapshot,
      coverage: "partial",
      warnings: [...snapshot.warnings, result.warning].sort(),
    };
  return {
    ...snapshot,
    candidates: [...snapshot.candidates, result.candidate].sort(
      compareRankedRenovateUpdates,
    ),
  };
}

/** Keep a known change visible, but never present old bytes as a fresh check. */
export function retainStaleArtifactReminder(
  snapshot: RenovateRankingSnapshot,
  result: ArtifactCheck,
  previous: RenovateRankingSnapshot | undefined,
): RenovateRankingSnapshot {
  if (previous === undefined || result.status !== "unavailable")
    return snapshot;
  const old = previous.candidates.find((candidate) =>
    candidate.targets.some(
      (target) =>
        target.manager === "artifact-digest-check" &&
        target.filePath === CATALOG &&
        target.packageName === "Plutonium updater",
    ),
  );
  const target = old?.targets.find(
    (item) =>
      item.manager === "artifact-digest-check" && item.filePath === CATALOG,
  );
  const prior = /^([a-f0-9]{64}) \((\d+) bytes\)$/u.exec(
    target?.targetValue ?? "",
  );
  const observedBytes = Number(prior?.[2]);
  if (
    prior?.[1] === undefined ||
    target?.digest !== prior[1] ||
    !Number.isSafeInteger(observedBytes) ||
    observedBytes <= 0 ||
    (result.pinned.sha256 === prior[1] && result.pinned.bytes === observedBytes)
  )
    return snapshot;

  const candidate = artifactCandidate(
    result.pinned,
    { sha256: prior[1], bytes: observedBytes },
    true,
  );
  return {
    ...snapshot,
    candidates: [...snapshot.candidates, candidate].sort(
      compareRankedRenovateUpdates,
    ),
  };
}

/** Carry a late observation only into a newer failed check of the same commit. */
export function retainLateArtifactReminder(
  current: RenovateRankingSnapshot,
  older: RenovateRankingSnapshot,
  artifact: ArtifactCheck,
): RenovateRankingSnapshot | undefined {
  if (
    artifact.status !== "changed" ||
    current.scannedAt <= older.scannedAt ||
    current.baseSha !== older.baseSha ||
    !current.warnings.includes(PLUTONIUM_UNAVAILABLE_WARNING) ||
    current.candidates.some((candidate) =>
      candidate.targets.some(
        (target) =>
          target.manager === "artifact-digest-check" &&
          target.filePath === CATALOG,
      ),
    )
  )
    return undefined;

  const target = artifact.candidate.targets[0];
  const pin = /^([a-f0-9]{64}) \((\d+) bytes\)$/u.exec(
    target?.currentValue ?? "",
  );
  const bytes = Number(pin?.[2]);
  if (
    pin?.[1] === undefined ||
    target?.currentDigest !== pin[1] ||
    !Number.isSafeInteger(bytes) ||
    bytes <= 0
  )
    return undefined;
  const merged = retainStaleArtifactReminder(
    current,
    {
      status: "unavailable",
      warning: PLUTONIUM_UNAVAILABLE_WARNING,
      pinned: { sha256: pin[1], bytes },
    },
    { ...older, candidates: [artifact.candidate] },
  );
  return merged === current ? undefined : merged;
}

async function downloadDigest(fetchImpl: ArtifactFetch, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(30_000);
  const response = await fetchImpl(UPDATER, {
    redirect: "error",
    signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Fetch failed");
  }
  if (response.body === null) throw new Error("Fetch failed");
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) > MAX_BYTES) {
    await response.body.cancel();
    throw new Error("Artifact exceeds download limit");
  }
  const digest = createHash("sha256");
  let bytes = 0;
  const stream: ReadableStream<Uint8Array> = response.body;
  for await (const chunk of stream) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BYTES) throw new Error("Artifact exceeds download limit");
    digest.update(chunk);
  }
  if (bytes === 0) throw new Error("Artifact is empty");
  return { bytes, sha256: digest.digest("hex") };
}

export async function checkPlutoniumArtifact(
  repoDir: string,
  options: { fetchImpl?: ArtifactFetch; signal?: AbortSignal | undefined } = {},
): Promise<ArtifactCheck> {
  options.signal?.throwIfAborted();
  // The catalog must be from the same checked-out commit as the Renovate scan.
  const pinned = CatalogSchema.parse(
    await Bun.file(path.join(repoDir, CATALOG)).json(),
  ).plutonium;
  let observed: { bytes: number; sha256: string };
  try {
    observed = await downloadDigest(options.fetchImpl ?? fetch, options.signal);
  } catch {
    options.signal?.throwIfAborted();
    return {
      status: "unavailable",
      pinned,
      warning: PLUTONIUM_UNAVAILABLE_WARNING,
    };
  }
  return observed.bytes === pinned.bytes && observed.sha256 === pinned.sha256
    ? { status: "matched" }
    : { status: "changed", candidate: artifactCandidate(pinned, observed) };
}

function artifactCandidate(
  pinned: ArtifactFingerprint,
  observed: ArtifactFingerprint,
  stale = false,
): RankedRenovateUpdate {
  const target = {
    manager: "artifact-digest-check",
    datasource: null,
    packageName: "Plutonium updater",
    filePath: CATALOG,
    currentValue: `${pinned.sha256} (${String(pinned.bytes)} bytes)`,
    targetValue: `${observed.sha256} (${String(observed.bytes)} bytes)`,
    currentVersion: null,
    targetVersion: null,
    currentDigest: pinned.sha256,
    digest: observed.sha256,
    sourceUrl: UPDATER,
    updateType: "digest",
  };
  return {
    id: candidateId("artifact-digest/plutonium", [target]),
    name: "Plutonium updater artifact",
    ecosystem: "artifact digest check",
    targets: [target],
    urgency: "medium",
    effort: "unknown",
    needed: true,
    rationale: stale
      ? "A previous updater digest differed from the current catalog pin, but the latest check failed. This observation is stale; recheck the artifact before updating its checksum and size."
      : "The official updater bytes differ from the catalog pin. Manually review the artifact and update its checksum and size.",
    evidenceUrls: [UPDATER],
    bake: {
      state: "unknown",
      eligibleAt: null,
      reason: "The upstream artifact has no release timestamp.",
    },
    blockers: [
      "Manual artifact review and checksum and size update required; never dispatch automatically.",
      ...(stale
        ? [
            "The last artifact observation is stale and could not be reverified.",
          ]
        : []),
    ],
  };
}
