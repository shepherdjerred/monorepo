import { createHash } from "node:crypto";
import {
  isRenovateUpdateEligible,
  RENOVATE_MAX_SCAN_AGE_MS,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { z } from "zod/v4";
import { openSeasonRefreshPr } from "#activities/scout/scout-season-refresh-git.ts";
import { renovatePublishingEnabled } from "#config/renovate-publishing.ts";
import type { readLatestRenovateEnrichment } from "#activities/ops/renovate-delta/s3-cache.ts";
import { RenovateVerificationReceiptSchema } from "#lib/renovate-verification/contract.ts";
import { createStructuredLogger } from "#observability/logging.ts";
import {
  executeRenovateBundle,
  type RenovateBundleInput,
  type RenovateBundlePublication,
  type RenovateBundleResult,
  type VerifiedRenovateBundle,
} from "./bundle.ts";
import {
  boundedProposalInput,
  readOptionalBundleEnrichment,
} from "./bundle-enrichment.ts";
import { verifiedPinTable } from "./bundle-pins.ts";
import { isSafeBundlePath } from "./bundle-policy.ts";
import { withRenovatePublicationCheckout } from "./bundle-publication-checkout.ts";
import {
  type WithPublicationCheckout,
  publishVerifiedBundle,
  verifyCommittedBundle,
} from "./dispatch/publisher.ts";
import {
  candidatesForDispatch,
  createDispatchSave,
  needsPublicationReconciliation,
  pruneDispatch,
  reconcilePublications,
  recordDisposition,
} from "./dispatch-state.ts";
import {
  createRenovateGitHub,
  hasWoodpeckerReceipt,
  woodpeckerAdmissionAvailable,
  type RenovateGitHub,
} from "./publication.ts";
import { createRenovateStore, type DispatchRecord } from "./store.ts";
import { hasManualOnlyTarget } from "./manual-only.ts";

const log = createStructuredLogger("renovate.dispatch");
const candidatesChangedReason =
  "The ranked candidates changed during verification. The bundle will be reverified.";

const DispatchInputSchema = z.strictObject({ preview: z.boolean().optional() });
export type RenovateDispatchInput = z.infer<typeof DispatchInputSchema>;

const uniqueStrings = z
  .array(z.string().min(1))
  .refine((items) => new Set(items).size === items.length);
const IsolatedDispatchAttemptSchema = z.strictObject({
  result: z.strictObject({
    candidateIds: uniqueStrings,
    attemptedCandidateIds: uniqueStrings,
    dispositions: z.array(
      z.strictObject({
        id: z.string().min(1),
        status: z.enum(["blocked", "oversized", "stale", "failed", "reserved"]),
        reason: z.string().min(1),
      }),
    ),
  }),
  verified: z
    .strictObject({
      baseSha: z.string().regex(/^[a-f0-9]{40}$/u),
      patch: z.string().min(1),
      diffSha256: z.string().regex(/^[a-f0-9]{64}$/u),
      changedFiles: uniqueStrings.refine(
        (files) =>
          files.length > 0 && files.every((file) => isSafeBundlePath(file)),
      ),
      pins: z.string().min(1),
      receipt: RenovateVerificationReceiptSchema,
    })
    .optional(),
});
export type IsolatedRenovateDispatchAttempt = z.infer<
  typeof IsolatedDispatchAttemptSchema
>;

type DispatchDependencies = {
  store?: Pick<
    ReturnType<typeof createRenovateStore>,
    "readRanking" | "readDispatch" | "writeDispatch"
  >;
  github?: () => Promise<RenovateGitHub>;
  execute?: typeof executeRenovateBundle;
  openPr?: typeof openSeasonRefreshPr;
  withPublicationCheckout?: WithPublicationCheckout;
  verifyCommit?: typeof verifyCommittedBundle;
  hasRoom?: typeof woodpeckerAdmissionAvailable;
  hasReceipt?: typeof hasWoodpeckerReceipt;
  enabled?: typeof renovatePublishingEnabled;
  readEnrichment?: typeof readLatestRenovateEnrichment;
  now?: () => number;
};

async function admissionHold(input: {
  preview: boolean;
  enabled: boolean;
  awaitingReceipt: boolean;
  candidates: number;
  hasRoom: typeof woodpeckerAdmissionAvailable;
}): Promise<string | undefined> {
  if (input.preview || input.candidates === 0) return;
  if (!input.enabled) return "Publishing is paused by the Temporal flag.";
  if (input.awaitingReceipt)
    return "Waiting for Woodpecker to acknowledge a previously submitted bundle.";
  return (await input.hasRoom()) ? undefined : "Woodpecker is at capacity.";
}

function recordAttempt(
  record: DispatchRecord,
  result: RenovateBundleResult,
  now: number,
): void {
  for (const disposition of result.dispositions) {
    recordDisposition(
      record,
      disposition.id,
      {
        status: disposition.status === "reserved" ? "queued" : "blocked",
        reason: disposition.reason,
        ...(disposition.status === "oversized" ? { revisedEffort: "l" } : {}),
      },
      now,
    );
  }
  if (result.publication?.status !== "queued") return;
  for (const id of result.candidateIds)
    recordDisposition(
      record,
      id,
      { status: "queued", reason: result.publication.reason },
      now,
    );
}

function dispatchServices(deps: DispatchDependencies) {
  return {
    clock: deps.now ?? Date.now,
    store: deps.store ?? createRenovateStore(),
    connectGitHub: deps.github ?? createRenovateGitHub,
    execute: deps.execute ?? executeRenovateBundle,
    openPr: deps.openPr ?? openSeasonRefreshPr,
    withPublicationCheckout:
      deps.withPublicationCheckout ?? withRenovatePublicationCheckout,
    verifyCommit: deps.verifyCommit ?? verifyCommittedBundle,
    hasRoom: deps.hasRoom ?? woodpeckerAdmissionAvailable,
    hasReceipt: deps.hasReceipt ?? hasWoodpeckerReceipt,
    isEnabled: deps.enabled ?? renovatePublishingEnabled,
  };
}

async function admitDispatch(
  preview: boolean,
  services: ReturnType<typeof dispatchServices>,
) {
  const { clock, store, connectGitHub, hasRoom, hasReceipt, isEnabled } =
    services;
  const now = clock();
  const [snapshot, record] = await Promise.all([
    store.readRanking(),
    store.readDispatch(),
  ]);
  const fresh =
    snapshot !== undefined &&
    now - Date.parse(snapshot.scannedAt) <= RENOVATE_MAX_SCAN_AGE_MS;
  const enabled = !preview && (await isEnabled());
  const canPublish = async () => (await isEnabled()) && (await hasRoom());
  const hasPublicationsToReconcile = Object.values(
    record.value.publications,
  ).some((publication) => needsPublicationReconciliation(publication));
  const hasCandidates =
    fresh && candidatesForDispatch(snapshot, record, now).length > 0;
  const needsGitHub =
    !preview && (hasPublicationsToReconcile || (enabled && hasCandidates));
  const github = needsGitHub ? await connectGitHub() : undefined;
  const save = createDispatchSave(store, record, preview);
  const awaitingReceipt =
    github === undefined
      ? false
      : await reconcilePublications({
          record,
          github,
          canPublish,
          stillEligible: (publication) =>
            fresh &&
            publication.candidates.every(({ id }) =>
              snapshot.candidates.some(
                (candidate) =>
                  candidate.id === id &&
                  !hasManualOnlyTarget(candidate) &&
                  isRenovateUpdateEligible(candidate, now),
              ),
            ),
          hasReceipt,
          now,
          save,
        });
  if (!fresh) {
    await save();
    return { outcome: "no-fresh-ranking" as const };
  }
  pruneDispatch(record, snapshot, now);
  const candidates = candidatesForDispatch(snapshot, record, now);
  const hold = await admissionHold({
    preview,
    enabled,
    awaitingReceipt,
    candidates: candidates.length,
    hasRoom,
  });
  if (hold !== undefined) {
    for (const { id } of candidates)
      recordDisposition(record, id, { status: "queued", reason: hold }, now);
    await save();
    return { outcome: "queued" as const, reason: hold };
  }
  if (candidates.length === 0) {
    await save();
    return { outcome: "idle" as const };
  }
  return {
    outcome: "ready" as const,
    preview,
    candidates,
    snapshot,
    record,
    save,
    github,
    canPublish,
  };
}

type ReadyDispatch = Extract<
  Awaited<ReturnType<typeof admitDispatch>>,
  { outcome: "ready" }
>;

async function bundleInput(
  { snapshot, candidates, github }: ReadyDispatch,
  deps: DispatchDependencies,
  transport: "in-process" | "activity",
): Promise<RenovateBundleInput> {
  const reservedPaths = (await github?.openWorkPaths()) ?? new Set<string>();
  const input = {
    candidates,
    reservedPaths: [...reservedPaths],
    rankedBaseSha: snapshot.baseSha,
  };
  const readEnrichment = () =>
    readOptionalBundleEnrichment(snapshot, log, deps.readEnrichment);
  return transport === "activity"
    ? await boundedProposalInput(input, readEnrichment)
    : { ...input, enrichmentByCandidate: await readEnrichment() };
}

function publicationCallback(
  { github, record, save, canPublish }: ReadyDispatch,
  {
    clock,
    openPr,
    withPublicationCheckout,
    verifyCommit,
  }: ReturnType<typeof dispatchServices>,
  previewReason: string,
) {
  return (bundle: VerifiedRenovateBundle): Promise<RenovateBundlePublication> =>
    github === undefined
      ? Promise.resolve({ status: "queued", reason: previewReason })
      : publishVerifiedBundle(
          {
            record,
            save,
            clock,
            github,
            canPublish,
            openPr,
            withPublicationCheckout,
            verifyCommit,
          },
          bundle,
        );
}

async function completeDispatch(
  admission: ReadyDispatch,
  result: RenovateBundleResult,
  clock: () => number,
) {
  recordAttempt(admission.record, result, clock());
  await admission.save();
  return {
    outcome: admission.preview ? ("preview" as const) : ("processed" as const),
    result,
  };
}

export async function dispatchRenovateBundle(
  request: RenovateDispatchInput = {},
  deps: DispatchDependencies = {},
) {
  const preview = DispatchInputSchema.parse(request).preview === true;
  const services = dispatchServices(deps);
  const admission = await admitDispatch(preview, services);
  if (admission.outcome !== "ready") return admission;
  const result = await services.execute(
    await bundleInput(admission, deps, "in-process"),
    publicationCallback(
      admission,
      services,
      "Preview verified the bundle locally.",
    ),
  );
  return completeDispatch(admission, result, services.clock);
}

export async function prepareIsolatedRenovateDispatch(
  request: RenovateDispatchInput = {},
  deps: DispatchDependencies = {},
) {
  const preview = DispatchInputSchema.parse(request).preview === true;
  const admission = await admitDispatch(preview, dispatchServices(deps));
  if (admission.outcome !== "ready") return admission;
  const input = await bundleInput(admission, deps, "activity");
  await admission.save();
  return { outcome: "ready" as const, input };
}

function parseIsolatedAttempt(attempt: IsolatedRenovateDispatchAttempt) {
  const parsed = IsolatedDispatchAttemptSchema.safeParse(attempt);
  if (!parsed.success)
    throw new Error("Invalid isolated Renovate verification result.");
  const { result, verified } = parsed.data;
  if (verified === undefined) {
    if (result.candidateIds.length > 0)
      throw new Error(
        "The proposed Renovate bundle has no native verification receipt.",
      );
    return parsed.data;
  }
  if (
    result.candidateIds.length === 0 ||
    verified.baseSha !== verified.receipt.baseSha ||
    verified.diffSha256 !== verified.receipt.diffSha256 ||
    createHash("sha256").update(verified.patch).digest("hex") !==
      verified.diffSha256
  ) {
    throw new Error(
      "The Renovate verification receipt does not match the proposed bundle.",
    );
  }
  const attempted = new Set(result.attemptedCandidateIds);
  const rejected = new Set(result.dispositions.map(({ id }) => id));
  if (result.candidateIds.some((id) => !attempted.has(id) || rejected.has(id)))
    throw new Error(
      "The Renovate verification result has inconsistent candidate IDs.",
    );
  return parsed.data;
}

export async function finishIsolatedRenovateDispatch(
  request: RenovateDispatchInput,
  attempt: IsolatedRenovateDispatchAttempt,
  deps: DispatchDependencies = {},
  signal: AbortSignal = new AbortController().signal,
) {
  signal.throwIfAborted();
  const preview = DispatchInputSchema.parse(request).preview === true;
  const { result, verified } = parseIsolatedAttempt(attempt);
  const services = dispatchServices(deps);
  const admission = await admitDispatch(preview, services);
  if (admission.outcome !== "ready") return admission;

  const eligible = new Map(
    admission.candidates.map((candidate) => [candidate.id, candidate]),
  );
  const currentResult = {
    ...result,
    attemptedCandidateIds: result.attemptedCandidateIds.filter((id) =>
      eligible.has(id),
    ),
    dispositions: result.dispositions.filter(({ id }) => eligible.has(id)),
  };
  if (verified === undefined)
    return completeDispatch(admission, currentResult, services.clock);

  const candidates = result.candidateIds.flatMap((id) => {
    const candidate = eligible.get(id);
    return candidate === undefined ? [] : [candidate];
  });
  if (candidates.length !== result.candidateIds.length) {
    await admission.save();
    return { outcome: "queued" as const, reason: candidatesChangedReason };
  }
  const targets = candidates.flatMap((candidate) => candidate.targets);
  const changedFiles = new Set(verified.changedFiles);
  if (targets.some(({ filePath }) => !changedFiles.has(filePath)))
    throw new Error(
      "The verified Renovate patch is missing ranked target paths.",
    );

  signal.throwIfAborted();
  const publication = await publicationCallback(
    admission,
    services,
    "Preview verified the bundle in an isolated Kubernetes Job.",
  )({
    baseSha: verified.baseSha,
    candidates,
    candidateIds: result.candidateIds,
    changedFiles: verified.changedFiles,
    diffSha256: verified.diffSha256,
    patch: verified.patch,
    signal,
    demo: verifiedPinTable(targets),
    verificationSummary: `- Exact ranked pins and changed paths verified in the isolated Kubernetes Job.
- Verification commands SHA-256: \`${verified.receipt.verificationSha256}\`.`,
  });
  return completeDispatch(
    admission,
    { ...currentResult, publication },
    services.clock,
  );
}
