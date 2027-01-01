import {
  RENOVATE_MIN_RELEASE_AGE_MS,
  type RankedRenovateUpdate,
  type RenovateRankingSnapshot,
  type RenovateTarget,
  renovateTargetSourceKey,
  renovateTargetToVersion,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { z } from "zod";
import { verifier } from "./verify.ts";

const evidence = z.string().trim().min(1);
const Replacement = z.strictObject({
  replacementVersion: z.string().regex(/^\d+\.\d+\.\d+$/u),
  replacementIntegrity: z
    .string()
    .regex(/^sha512-[A-Za-z0-9+/]{85}[AQgw]==$/u)
    .optional(),
});
const Decision = z.union([
  z.strictObject({
    status: z.literal("held"),
    evidence,
    reevaluateWhen: evidence,
  }),
  z.strictObject({
    status: z.literal("applied"),
    evidence,
    verifiedImage: z
      .strictObject({
        digest: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
        publishedAt: z.iso.datetime(),
      })
      .optional(),
  }),
  z.strictObject({
    status: z.literal("superseded"),
    evidence,
    ...Replacement.partial().shape,
  }),
  z.strictObject({
    status: z.literal("superseded"),
    evidence,
    replacements: z.record(z.string(), Replacement),
  }),
]);
type Decision = z.infer<typeof Decision>;
const Decisions = z.strictObject({
  baseSha: z.string(),
  decisions: z.record(z.string(), Decision),
});

type Check = { target: RenovateTarget; errors: string[] | undefined };

function sameSource(a: RenovateTarget, b: RenovateTarget) {
  return (
    a.filePath === b.filePath &&
    a.manager === b.manager &&
    renovateTargetSourceKey(a) === renovateTargetSourceKey(b)
  );
}

// A newer ranked pin can satisfy an older alternative, including a digest
// update for a tag we moved off. Never infer this from a manifest range.
function supersedes(newer: RenovateTarget, older: RenovateTarget) {
  const a = renovateTargetToVersion(newer);
  const b = renovateTargetToVersion(older);
  const release = /^v?\d+\.\d+\.\d+$/u;
  return (
    sameSource(newer, older) &&
    release.test(a) &&
    release.test(b) &&
    Bun.semver.order(a, b) > 0
  );
}

function result(
  checks: Check[],
  verified: RenovateTarget[],
  decision: Decision | undefined,
) {
  const errors: string[] = [];
  const supersededBy: string[] = [];
  for (const { target, errors: issues } of checks) {
    const label = `${target.filePath} (${target.packageName})`;
    if (issues === undefined) {
      if (decision === undefined)
        errors.push(`${label}: requires native verification`);
      continue;
    }
    if (issues.length === 0) continue;
    const replacement = verified.find((pin) => supersedes(pin, target));
    if (replacement === undefined) {
      errors.push(...issues.map((issue) => `${label}: ${issue}`));
    } else {
      supersededBy.push(`${label} ${renovateTargetToVersion(replacement)}`);
    }
  }
  if (decision?.status === "held") return { status: "held", errors };
  if (errors.length > 0) return { status: "unresolved", errors };
  if (supersededBy.length > 0) return { status: "superseded", supersededBy };
  return { status: decision?.status ?? "applied" };
}

function needsReview(candidate: RankedRenovateUpdate) {
  return (
    candidate.bake.state === "ready" || candidate.securityAdvisory !== undefined
  );
}

function releaseAge(candidate: RankedRenovateUpdate, scannedAt: string) {
  const { latestReleaseAt } = candidate.bake;
  if (latestReleaseAt === undefined) return "unknown";
  if (
    Date.parse(scannedAt) - Date.parse(latestReleaseAt) >=
    RENOVATE_MIN_RELEASE_AGE_MS
  )
    return "30d+";
  return candidate.securityAdvisory !== undefined &&
    candidate.bake.state === "ready"
    ? "accelerated"
    : "<30d";
}

// Advisory feeds can report a fixed tag before Renovate resolves its digest.
// A registry lookup may supply that missing value, never replace a ranked one.
function reviewedImage(
  candidate: RankedRenovateUpdate,
  decision: Decision | undefined,
  scannedAt: string,
) {
  if (decision?.status !== "applied" || !decision.verifiedImage)
    return candidate.targets;
  const [target] = candidate.targets;
  const { digest, publishedAt } = decision.verifiedImage;
  if (
    !candidate.securityAdvisory ||
    candidate.targets.length !== 1 ||
    target?.datasource !== "docker" ||
    target.filePath !== "packages/version-catalog/src/catalog.json" ||
    target.digest !== null ||
    Date.parse(publishedAt) > Date.parse(scannedAt)
  )
    throw new Error(`Invalid registry evidence for ${candidate.name}`);
  return [{ ...target, digest }];
}

// Check a newly aged version against every original workspace and lock.
function reviewedTarget(
  target: RenovateTarget,
  decision: Extract<Decision, { status: "superseded" }>,
) {
  const pin =
    "replacements" in decision
      ? decision.replacements[target.packageName]
      : decision;
  if (pin === undefined)
    throw new Error(`Missing replacement for ${target.packageName}`);
  const { replacementVersion, replacementIntegrity } = pin;
  if (replacementVersion === undefined) {
    if (replacementIntegrity !== undefined)
      throw new Error(`Invalid replacement for ${target.packageName}`);
    return target;
  }
  const replacement = {
    ...target,
    targetVersion: replacementVersion,
    digest: replacementIntegrity ?? null,
  };
  if (
    target.datasource !== "npm" ||
    (replacementIntegrity === undefined && target.digest !== null) ||
    (replacementIntegrity !== undefined &&
      (target.manager !== "bun" ||
        !target.filePath.endsWith("package.json"))) ||
    !supersedes(replacement, target)
  )
    throw new Error(`Invalid replacement for ${target.packageName}`);
  return replacement;
}

function reviewedTargets(
  candidate: RankedRenovateUpdate,
  decision: Decision | undefined,
  scannedAt: string,
) {
  if (decision?.status !== "superseded") {
    return reviewedImage(candidate, decision, scannedAt);
  }
  if ("replacements" in decision) {
    const names = new Set(candidate.targets.map((t) => t.packageName));
    const provided = Object.keys(decision.replacements);
    if (
      provided.length !== names.size ||
      provided.some((name) => !names.has(name))
    )
      throw new Error(`Replacement names differ from ${candidate.id}`);
  }
  return candidate.targets.map((target) => reviewedTarget(target, decision));
}

export async function reconcile(
  snapshot: RenovateRankingSnapshot,
  read: (file: string) => Promise<string | undefined>,
  input?: unknown,
) {
  const { baseSha, scannedAt, coverage, warnings, lookupWarnings, candidates } =
    snapshot;
  if (new Set(candidates.map((c) => c.id)).size !== candidates.length)
    throw new Error("Duplicate candidate ID");
  const decisions = Decisions.parse(
    input === undefined ? { baseSha, decisions: {} } : input,
  );
  if (decisions.baseSha !== baseSha)
    throw new Error("Decisions belong to a different baseline");
  const check = verifier(read);
  const decisionMap = new Map(Object.entries(decisions.decisions));
  const reviewed: { candidate: RankedRenovateUpdate; checks: Check[] }[] = [];
  for (const candidate of candidates) {
    if (!needsReview(candidate)) continue;
    const checks: Check[] = [];
    const decision = decisionMap.get(candidate.id);
    for (const target of reviewedTargets(candidate, decision, scannedAt)) {
      const errors = await check(target);
      if (
        decision === undefined &&
        candidate.securityAdvisory !== undefined &&
        releaseAge(candidate, scannedAt) !== "30d+"
      ) {
        checks.push({
          target,
          errors: [
            ...(errors ?? []),
            "requires security applicability and release-date evidence",
          ],
        });
      } else {
        checks.push({ target, errors });
      }
    }
    reviewed.push({ candidate, checks });
  }
  const verified = reviewed.flatMap(({ candidate, checks }) => {
    if (
      candidate.bake.state !== "ready" ||
      decisionMap.get(candidate.id)?.status === "held"
    )
      return [];
    return checks
      .filter((item) => item.errors?.length === 0)
      .map((item) => item.target);
  });
  const rows = reviewed.map(({ candidate, checks }) => {
    const { id, name, bake, securityAdvisory, targets } = candidate;
    const decision = decisionMap.get(id);
    decisionMap.delete(id);
    return {
      id,
      name,
      bake,
      releaseAge: releaseAge(candidate, scannedAt),
      securityAdvisory,
      targets,
      decision,
      ...result(checks, verified, decision),
    };
  });
  if (decisionMap.size > 0)
    throw new Error(
      `Unknown or out-of-scope decisions: ${[...decisionMap.keys()].join(", ")}`,
    );
  const policyHolds = candidates
    .filter((c) => !needsReview(c))
    .map(({ id, name, bake }) => ({ id, name, bake }));
  const counts = {
    candidates: candidates.length,
    policyHolds: policyHolds.length,
    applied: rows.filter((r) => r.status === "applied").length,
    superseded: rows.filter((r) => r.status === "superseded").length,
    held: rows.filter((r) => r.status === "held").length,
    unresolved: rows.filter((r) => r.status === "unresolved").length,
  };
  const advisoryCounts = {
    reviewed: rows.filter((r) => r.securityAdvisory !== undefined).length,
    accelerated: rows.filter((r) => r.releaseAge === "accelerated").length,
    held: rows.filter(
      (r) => r.securityAdvisory !== undefined && r.status === "held",
    ).length,
    unresolved: rows.filter(
      (r) => r.securityAdvisory !== undefined && r.status === "unresolved",
    ).length,
  };
  return {
    baseSha,
    scannedAt,
    coverage,
    warnings,
    lookupWarnings,
    counts,
    advisoryCounts,
    rows,
    policyHolds,
  };
}
