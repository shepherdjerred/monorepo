import type { ReactNode } from "react";
import { GitCompareArrowsIcon } from "lucide-react";
import { RouterLink } from "./router.tsx";
import { ButtonLink, HeaderBar } from "@shepherdjerred/console-ui";
import { useDeployments } from "./api.ts";
import { stageLabel, splitDeploymentId } from "./model.ts";
import { comparePath, pairedStage } from "./views/compare-model.ts";
import { DriftChip } from "./views/drift-chip.tsx";
import { deploymentCounts, itemCount } from "./views/drift-model.ts";
import { FetchLiveness } from "./views/usage-panel.tsx";
import { useDrift } from "./views/views-api.ts";

/**
 * A deployment's header bar: catalog and stage as the title, then its
 * revision and when a consumer last fetched it, its drift and a link to
 * compare it with its other stage.
 */
export function DeploymentHeading({
  catalog,
  stage,
  revision,
  lead,
}: {
  readonly catalog: string;
  readonly stage: string;
  /** The stored revision; undefined while the document loads. */
  readonly revision?: number | undefined;
  /** A back link, while a flag is open. */
  readonly lead?: ReactNode;
}): React.JSX.Element {
  const id = `${catalog}/${stage}`;
  const deployments = useDeployments();
  const drift = useDrift();
  const ids = deployments.data?.map((deployment) => deployment.id) ?? [];
  const partner = pairedStage(ids, id);
  const entry = drift.data?.deployments.find(
    (deployment) => deployment.id === id,
  );
  const compare =
    partner === undefined
      ? undefined
      : stage === "beta"
        ? comparePath(id, partner)
        : comparePath(partner, id);
  const drifted = entry !== undefined && itemCount(deploymentCounts(entry)) > 0;
  return (
    <HeaderBar
      lead={lead}
      title={`${catalog} / ${stageLabel(stage)}`}
      meta={
        <span className="fl-meta-line">
          <span data-revision="">
            {revision === undefined
              ? "Loading…"
              : `Revision ${String(revision)}`}
          </span>
          <FetchLiveness deployment={id} />
        </span>
      }
      actions={
        <>
          {drifted ? <DriftChip entry={entry} /> : null}
          {partner === undefined || compare === undefined ? null : (
            <ButtonLink render={<RouterLink href={compare} />}>
              <GitCompareArrowsIcon aria-hidden="true" />
              Compare with {stageLabel(splitDeploymentId(partner).stage)}
            </ButtonLink>
          )}
        </>
      }
    />
  );
}
