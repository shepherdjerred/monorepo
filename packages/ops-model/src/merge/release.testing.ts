import { MergeReleaseSchema } from "./release.ts";
import { MergeProducerSchema } from "./index.ts";

/** Synthetic identifiers for cross-package deployment tests. */
export function fixtureMergeRelease(
  stage: "active" | "provisioned" = "active",
) {
  const producers = MergeProducerSchema.options;
  const release = MergeReleaseSchema.parse({
    stage,
    appId: 123,
    appLogin: "merger[bot]",
    authItem: "a".repeat(26),
    providerItem: "b".repeat(26),
    producerLogins: Object.fromEntries(
      producers.map((id) => [id, "fixture[bot]"]),
    ),
    producerItems: Object.fromEntries(
      producers.map((id, index) => [
        id,
        String.fromCodePoint(99 + index).repeat(26),
      ]),
    ),
  });
  if (release.stage === "prepared")
    throw new Error("Fixture requires a configured release");
  return release;
}
