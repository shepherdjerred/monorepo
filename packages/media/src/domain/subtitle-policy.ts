import type { z } from "zod";
import type { SubtitlePolicySchema } from "#shared/subtitle-policy.ts";
import {
  subtitleAccepted,
  type SubtitleQuality,
  type SubtitleVideo,
} from "./subtitle-quality.ts";

export function subtitlePolicySatisfaction(input: {
  rules: z.infer<typeof SubtitlePolicySchema>;
  subtitles: readonly SubtitleQuality[];
  asset: SubtitleVideo;
  audioLanguages: readonly string[] | null;
}) {
  const reasons = [...input.rules.protectedReasons];
  const missing = input.rules.targets.filter((target) => {
    if (target.audio !== "any" && input.audioLanguages === null) {
      reasons.push("subtitle_audio_evidence_unknown");
      return true;
    }
    const matches =
      input.audioLanguages?.includes(target.audioLanguage) === true;
    if (
      (matches && target.audio === "exclude_matching") ||
      (!matches && target.audio === "only_matching")
    )
      return false;
    return !input.subtitles.some((subtitle) =>
      subtitleAccepted({
        subtitle,
        asset: input.asset,
        target,
      }),
    );
  });
  return {
    satisfied: reasons.length === 0 && missing.length === 0,
    missing,
    protectedReasons: [...new Set(reasons)],
  };
}
