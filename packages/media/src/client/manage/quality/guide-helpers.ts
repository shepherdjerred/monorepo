import type {
  QualityGuideApply,
  QualityGuideKind,
  QualityGuideVariant,
} from "#shared/quality-guide/contract.ts";
import type { ScoreRow } from "./profile-model.ts";

export function overrideRows(
  overrides: Readonly<Record<string, number>>,
): ScoreRow[] {
  return Object.entries(overrides).map(([key, score], index) => ({
    id: `loaded-${String(index)}`,
    key,
    score: String(score),
  }));
}

export function formatCount(count: number | undefined): string {
  return count === undefined
    ? "The guide’s formats"
    : `${String(count)} formats from the guide`;
}

export function overridesFrom(rows: readonly ScoreRow[]): unknown {
  return Object.fromEntries(rows.map((row) => [row.key, Number(row.score)]));
}

export function buildApplyPayload(
  previewData:
    | {
        kind: QualityGuideKind;
        variant: QualityGuideVariant;
        revision: string;
        contentHash: string;
        rules: {
          managedGuide?: { scoreOverrides: Record<string, number> } | undefined;
        };
      }
    | undefined,
  profilesData: readonly { id: string; version: number }[] | undefined,
  profileId: string | null,
): QualityGuideApply {
  if (previewData === undefined) {
    throw new Error("Preview the selected guide first.");
  }
  if (previewData.rules.managedGuide === undefined) {
    throw new Error("The guide preview omitted its source contract.");
  }
  const profile = profilesData?.find((entry) => entry.id === profileId);
  if (profileId !== null && profile === undefined) {
    throw new Error("Refresh the selected profile before applying.");
  }
  return {
    kind: previewData.kind,
    variant: previewData.variant,
    scoreOverrides: previewData.rules.managedGuide.scoreOverrides,
    expectedRevision: previewData.revision,
    expectedContentHash: previewData.contentHash,
    profileId,
    expectedVersion: profile?.version ?? 0,
  };
}
