import { z } from "zod";
import { compareProviderCandidates } from "#domain/provider-selection.ts";
import { CorpusInputSchema, CorpusNativeProfileSchema } from "./contract.ts";
import {
  replayCorpusCandidate,
  type CorpusCandidateResult,
  type CorpusProfile,
} from "./replay.ts";

const retained = z.strictObject({
  profile: CorpusNativeProfileSchema,
  inputs: z.array(CorpusInputSchema).min(1).max(5),
});

function rejectionReason(candidate: CorpusCandidateResult) {
  if (candidate.attributes.identityConfidence !== "exact") return "identity";
  if (candidate.reasons.includes("minimum_seeders_not_met"))
    return "insufficientSeeds";
  if (candidate.reasons.includes("release_previously_rejected"))
    return "priorRejection";
  if (candidate.reasons.includes("release_delay_pending")) return "delay";
  if (candidate.reasons.includes("provider_disabled")) return "disabled";
  if (candidate.reasons.includes("resolved_source_parse_unsupported"))
    return "unsupportedReleaseName";
  if (candidate.edition !== "standard_unmarked") return "edition";
  return "otherPolicy";
}

async function observe(
  data: z.infer<typeof CorpusInputSchema>,
  policy: CorpusProfile,
  executable: string,
) {
  if (data.current !== null || data.candidates.length > 12)
    throw new Error("Expected a bounded empty-library comparison");
  const accepted: CorpusCandidateResult["ranking"][] = [];
  const rejected: string[] = [];
  for (const raw of data.candidates) {
    if (raw.observation === undefined)
      throw new Error("Provider observation missing");
    const result = await replayCorpusCandidate(data, raw, policy, executable);
    if (result.accepted) accepted.push(result.ranking);
    else rejected.push(rejectionReason(result));
  }
  return { accepted: accepted.sort(compareProviderCandidates), rejected };
}

/** Predict listing preference in a hypothetical empty library. Never treat
 * saved release matches, evaluations or import outcomes as ground truth. */
export async function replayRetained(input: unknown, executable: string) {
  const parsed = retained.parse(input);
  const { id, version, rules } = parsed.profile;
  if (
    rules.managedGuide?.variant === undefined ||
    rules.resolved?.householdPolicy === undefined
  )
    throw new Error("A literal managed profile is required");
  const profile = { id, version, ...rules };
  let considered = 0,
    eligible = 0,
    multipleEligibleListings = 0;
  const rejections = new Map<string, number>();
  const selected = { guide: 0, fallback: 0, none: 0, unknownSeeds: 0 };
  for (const data of parsed.inputs) {
    const { accepted, rejected } = await observe(
      data,
      { kind: "native", profile },
      executable,
    );
    considered += data.candidates.length;
    for (const reason of rejected)
      rejections.set(reason, (rejections.get(reason) ?? 0) + 1);
    eligible += accepted.length;
    const [first, alternative] = accepted;
    if (alternative !== undefined) multipleEligibleListings++;
    if (first === undefined) {
      selected.none++;
      continue;
    }
    if (first.fallbackDistanceBytes === undefined) selected.guide++;
    else selected.fallback++;
    if (first.seeders === null) selected.unknownSeeds++;
  }
  return {
    evidence: "retained_movie_listings_at_last_observation",
    targets: parsed.inputs.length,
    considered,
    eligible,
    selected,
    multipleEligibleListings,
    rejections: Object.fromEntries(rejections),
    limits: {
      householdHistory: "independent_sample",
      priorCopy: "assumed_absent",
      sourceReferences: "title_only",
      admission: "listing_policy_only",
      download: "not_exercised",
      playback: "unverified",
    },
  };
}
