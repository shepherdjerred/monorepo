import { Link } from "@tanstack/react-router";
import type { ExecutionTrace } from "#shared/hub/hub-contract.ts";
import { PageHeader } from "#client/components/page-header.tsx";
import { Status } from "#client/components/status.tsx";
import { ShortSha, ToolLinks } from "#client/components/links.tsx";
import { CiRunPanel, SourcePanel } from "#client/components/integrations.tsx";
import { PipelineGraph } from "#client/components/pipeline/pipeline-graph.tsx";
import { traceStages } from "#client/components/pipeline/trace-view-model.ts";
import { artifactToolLinks } from "#shared/hub/artifact-links.ts";
import { revisionLabel } from "#client/components/identifier.tsx";
import { Section, State } from "@shepherdjerred/console-ui";

function Artifacts({ trace }: { trace: ExecutionTrace }) {
  return (
    <Section title="Artifacts">
      {trace.artifacts.length === 0 ? (
        <State kind="empty">This change published no artifacts.</State>
      ) : (
        <div className="ui-table-scroll">
          <table className="ui-table" data-stack>
            <thead>
              <tr>
                <th scope="col">Component</th>
                <th scope="col">Version</th>
                <th scope="col">Digest</th>
                <th scope="col">Registry</th>
              </tr>
            </thead>
            <tbody>
              {trace.artifacts.map((artifact) => (
                <tr key={artifact.id}>
                  <th scope="row" data-label="Component">
                    {artifact.component}
                    <small className="subline">{artifact.kind}</small>
                  </th>
                  <td data-label="Version" className="ui-mono">
                    {artifact.version}
                  </td>
                  <td data-label="Digest" className="ui-mono">
                    <abbr title={artifact.digest}>
                      {artifact.digest.slice(0, 19)}…
                    </abbr>
                  </td>
                  <td data-label="Registry">
                    <ToolLinks links={artifactToolLinks(artifact)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

export function TracePage({
  trace,
  title,
}: {
  trace: ExecutionTrace;
  title: string;
}) {
  const build = trace.build;
  return (
    <>
      <PageHeader
        lead={
          <Link
            to="/pipelines/$serviceId"
            params={{ serviceId: trace.service.id }}
          >
            {trace.service.title}
          </Link>
        }
        title={title}
        description={
          <>
            <Status value={trace.status} />{" "}
            {build === null ? (
              "Composed by hand from existing artifacts."
            ) : (
              <>
                Commit <ShortSha sha={build.sourceRevision} />
                {build.qualificationReason !== null &&
                  ` · ${build.qualificationReason}`}
              </>
            )}
          </>
        }
        actions={
          build === null ? undefined : (
            <ToolLinks links={build.links} look="button" />
          )
        }
      />
      <PipelineGraph label="Path of this change" stages={traceStages(trace)} />
      {build !== null &&
        (build.sourceKind === "ci" || build.pipelineNumber !== null) && (
          <div className="ui-columns">
            {build.sourceKind === "ci" && (
              <SourcePanel buildId={build.id} sha={build.sourceRevision} />
            )}
            {build.pipelineNumber !== null && <CiRunPanel buildId={build.id} />}
          </div>
        )}
      <Artifacts trace={trace} />
      {trace.versionSet !== null && (
        <p className="ui-section-body">
          <Link
            to="/versions/$versionSetId"
            params={{ versionSetId: trace.versionSet.id }}
          >
            Version set {revisionLabel(trace.versionSet.revision)}
          </Link>{" "}
          selects these artifacts for deployment.
        </p>
      )}
    </>
  );
}
