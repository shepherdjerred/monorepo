import { isCanceledPipeline } from "#lib/ci/status.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";
import { spread, spreadLine, type Spread } from "./spread.ts";

/** What the `images` step depends on (lanes/artifacts.ts in the CI config). */
const IMAGES_DEPENDENCIES = new Set(["verify", "catalog-reconcile"]);

export type ImagesScorecard = {
  /** Dependencies finished to the first `images` step starting. */
  readonly wait: Spread;
  /** Pushes stopped, with a newer push queued, before `images` started. */
  readonly superseded: number;
};

export function imagesScorecard(
  pipelines: readonly WoodpeckerPipeline[],
): ImagesScorecard {
  const pushes = pipelines.filter(
    (pipeline) => pipeline.event === "push" && pipeline.branch === "main",
  );
  const waits: number[] = [];
  let superseded = 0;
  for (const push of pushes) {
    const images = push.workflows.find(
      (workflow) => workflow.name === "images",
    );
    const dependencies = push.workflows.filter((workflow) =>
      IMAGES_DEPENDENCIES.has(workflow.name),
    );
    if (
      images === undefined ||
      dependencies.length === 0 ||
      dependencies.some((workflow) => workflow.state !== "success")
    )
      continue;
    const ready = Math.max(
      ...dependencies.map((workflow) => workflow.finished ?? 0),
    );
    const starts = (images.children ?? []).flatMap((step) =>
      step.started === undefined || step.started === 0 ? [] : [step.started],
    );
    if (starts.length > 0) waits.push(Math.max(0, Math.min(...starts) - ready));
    else if (
      (["killed", "canceled"].includes(push.status) ||
        isCanceledPipeline(push)) &&
      pushes.some(
        (other) =>
          other.number > push.number &&
          (other.created ?? 0) <= (push.finished ?? 0),
      )
    )
      superseded++;
  }
  return { wait: spread(waits), superseded };
}

export function formatImages(card: ImagesScorecard): string[] {
  return [
    "Main images build, after its dependencies finished:",
    spreadLine("wait to start", card.wait),
    `  superseded     ${String(card.superseded)} push(es) while waiting`,
  ];
}
