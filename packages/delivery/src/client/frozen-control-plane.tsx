import { Fact, Facts } from "#client/components/facts.tsx";
import type { ControlPlaneUpgradeSnapshot } from "#shared/contract.ts";
import { Notice } from "#client/components/notices.tsx";

export function FrozenControlPlane({
  snapshot,
}: {
  snapshot: ControlPlaneUpgradeSnapshot;
}) {
  const selections = [
    { role: "Previous controller image", artifact: snapshot.previousArtifact },
    { role: "Selected controller image", artifact: snapshot.nextArtifact },
    {
      role: "Previous controller chart",
      artifact: snapshot.priorChartArtifact,
    },
    { role: "Selected controller chart", artifact: snapshot.chartArtifact },
  ];
  return (
    <section aria-label="Frozen control-plane upgrade">
      <h3>Independent control-plane upgrade</h3>
      <Notice>
        Existing operations drain before controller replacement. New execution
        waits until this operation or its independent recovery settles.
      </Notice>
      <p className="mono">
        Original chart source {snapshot.source.id}
        <small className="subline">{snapshot.source.sourceRevision}</small>
      </p>
      <p>
        {snapshot.priorSelectionManaged
          ? "Prior source includes the exact Helm image parameter."
          : "Prior source has no managed Helm image parameter."}{" "}
        Independent native verification must prove the frozen original selection
        before replacement.
      </p>
      <Facts>
        {selections.map(({ role, artifact }) => (
          <Fact key={role} label={role} mono>
            {artifact.id}
            <small className="subline">{artifact.digest}</small>
            <small className="subline">
              Owner {artifact.serviceId} · build {artifact.buildId}
            </small>
            <small className="subline">{artifact.sourceRevision}</small>
            <small className="subline">{artifact.uri}</small>
          </Fact>
        ))}
      </Facts>
    </section>
  );
}
