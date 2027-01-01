import { Fact, Facts } from "#client/components/facts.tsx";
import type { Deployment } from "#shared/contract.ts";
import { Deadline } from "#client/components/moment.tsx";
import { Notice } from "#client/components/notices.tsx";
import { Disclosure } from "@shepherdjerred/console-ui";

export function FrozenPlatform({
  snapshot,
}: {
  snapshot: NonNullable<Deployment["platformSnapshot"]>;
}) {
  return (
    <section aria-label="Frozen platform release">
      <h3>
        {snapshot.kind === "root-release"
          ? "Exact root chart inventory"
          : snapshot.kind === "tofu-plan"
            ? "Read-only OpenTofu plan"
            : "Exact saved OpenTofu plan"}
      </h3>
      <Notice tone="info">
        {snapshot.kind === "tofu-plan"
          ? "Planning changes no infrastructure and does not accept an application release."
          : "Infrastructure acceptance is recorded separately from application versions."}
      </Notice>
      <Facts>
        <Fact label="Original source build" mono>
          {snapshot.source.id}
          <small className="subline">{snapshot.source.sourceRevision}</small>
          <small className="subline">
            Repository {snapshot.source.repositoryId} · pipeline{" "}
            {snapshot.source.pipelineNumber}
          </small>
        </Fact>
        {snapshot.kind !== "root-release" && (
          <Fact label="State stack">{snapshot.stack}</Fact>
        )}
        {snapshot.kind === "tofu-apply" && (
          <>
            <Fact label="Saved plan digest" mono>
              {snapshot.plan.planDigest}
              <small className="subline">
                Plan deployment {snapshot.planDeploymentId}
              </small>
            </Fact>
            <Fact label="State identity" mono>
              {snapshot.plan.state.lineage}
              <small className="subline">
                Serial {snapshot.plan.state.serial}
              </small>
            </Fact>
            <Fact label="Plan changes">
              Create {snapshot.plan.changes.create} · update{" "}
              {snapshot.plan.changes.update} · delete{" "}
              {snapshot.plan.changes.delete} · replace{" "}
              {snapshot.plan.changes.replace} · import{" "}
              {snapshot.plan.changes.import ?? "unknown"}
            </Fact>
            <Fact label="Plan expiry">
              <Deadline value={snapshot.plan.expiresAt} />
            </Fact>
            <Fact label="Original plan Job" mono>
              {snapshot.plan.nativeJob.name}
              <small className="subline">
                UID {snapshot.plan.nativeJob.uid}
              </small>
              <small className="subline">
                Fingerprint {snapshot.plan.nativeJob.specFingerprint}
              </small>
            </Fact>
          </>
        )}
      </Facts>
      {snapshot.kind === "root-release" && (
        <div className="ui-table-scroll">
          <table className="ui-table" data-stack>
            <thead>
              <tr>
                <th scope="col">Chart</th>
                <th scope="col">Original artifact</th>
                <th scope="col">Exact bytes and source</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.charts.map(({ name, artifact }) => (
                <tr key={name}>
                  <td data-label="Chart">{name}</td>
                  <td data-label="Original artifact" data-wrap className="mono">
                    {artifact.id}
                    <small className="subline">Build {artifact.buildId}</small>
                  </td>
                  <td
                    data-label="Exact bytes and source"
                    data-wrap
                    className="mono"
                  >
                    {artifact.digest}
                    <small className="subline">{artifact.sourceRevision}</small>
                    <small className="subline">{artifact.uri}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {snapshot.prerequisites.length > 0 && (
        <Disclosure title="Exact prerequisites">
          <ul className="plain-list">
            {snapshot.prerequisites.map((entry) => (
              <li
                key={
                  entry.kind === "site"
                    ? `site:${entry.environmentId}:${entry.artifactId}`
                    : entry.kind === "tofu"
                      ? `tofu:${entry.stack}:${entry.sourceBuildId}`
                      : `root:${entry.sourceBuildId}`
                }
                className="mono"
              >
                {entry.kind === "site"
                  ? `${entry.environmentId} accepts ${entry.artifactId}`
                  : entry.kind === "tofu"
                    ? `${entry.stack} accepts source ${entry.sourceBuildId}`
                    : `Root accepts source ${entry.sourceBuildId}`}
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </section>
  );
}
