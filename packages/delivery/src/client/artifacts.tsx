import { Fact, Facts } from "#client/components/facts.tsx";
import { Link } from "@tanstack/react-router";
import type { BuildSourceKind } from "#shared/artifact-contract.ts";
import type { VersionSetRevision } from "#shared/contract.ts";
import type { BuildWithArtifacts } from "#shared/hub/hub-contract.ts";
import { artifactToolLinks } from "#shared/hub/artifact-links.ts";
import { Status } from "#client/components/status.tsx";
import { ShortSha, ToolLinks } from "#client/components/links.tsx";
import type { CatalogNames } from "#client/components/catalog-name.tsx";
import { Disclosure } from "@shepherdjerred/console-ui";

/** What qualified a build that has no CI run to link. */
function evidenceSummary(sourceKind: BuildSourceKind) {
  switch (sourceKind) {
    case "ci": {
      return "CI verification";
    }
    case "image-refresh": {
      return "Verified image refresh Job";
    }
    case "upstream": {
      return "Original upstream bytes verified";
    }
    case "licensed-bundle": {
      return "Licensed bundle verification";
    }
    case "attested": {
      return "Operator attestation";
    }
    case "migrated": {
      return "Carried from its original qualified build";
    }
  }
}

/**
 * Each build with its qualification, artifacts and evidence; the page says
 * when there are none. A service is named as the overview names it, with its
 * slug beneath; the build's own id is a hover title, since nobody reads it.
 */
export function BuildTable({
  builds,
  names,
}: {
  builds: BuildWithArtifacts[];
  names?: CatalogNames | undefined;
}) {
  return (
    <div className="ui-table-scroll">
      <table className="ui-table" data-stack>
        <thead>
          <tr>
            <th scope="col">Service</th>
            <th scope="col">Source</th>
            <th scope="col">Qualification</th>
            <th scope="col">Artifacts</th>
            <th scope="col">Evidence</th>
          </tr>
        </thead>
        <tbody>
          {builds.map((build) => (
            <tr key={build.id}>
              <td data-label="Service" data-wrap>
                <div title={`Build ${build.id}`}>
                  <strong>
                    {names?.service(build.serviceId) ?? build.serviceId}
                  </strong>
                  {(names?.service(build.serviceId) ?? build.serviceId) !==
                    build.serviceId && (
                    <small className="mono">{build.serviceId}</small>
                  )}
                </div>
              </td>
              <td data-label="Source" data-wrap>
                <Link to="/builds/$" params={{ _splat: build.id }}>
                  <ShortSha sha={build.sourceRevision} />
                </Link>
              </td>
              <td data-label="Qualification" data-wrap>
                <div>
                  <Status value={build.status} />
                  <small>
                    {build.qualificationReason ??
                      (build.status === "pending"
                        ? "Waiting for exact source CI verification"
                        : "")}
                  </small>
                </div>
              </td>
              <td data-label="Artifacts" data-wrap>
                <ul className="artifact-list">
                  {build.artifacts.map((artifact) => (
                    <li key={artifact.id}>
                      <span className="mono">
                        {artifact.component}@{artifact.version}
                      </span>
                      <ToolLinks links={artifactToolLinks(artifact)} />
                    </li>
                  ))}
                </ul>
              </td>
              <td data-label="Evidence" data-wrap>
                {build.ciUrl === null ? (
                  <span>{evidenceSummary(build.sourceKind)}</span>
                ) : (
                  <a href={build.ciUrl}>
                    View CI<span aria-hidden="true"> ↗</span>
                  </a>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SelectedArtifacts({
  version,
}: {
  version: VersionSetRevision;
}) {
  return (
    <Disclosure title="Selected artifacts">
      <Facts>
        {Object.entries(version.components).map(([component, artifact]) => (
          <Fact key={component} label={component}>
            {artifact.version}
            <small className="subline mono">{artifact.digest}</small>
            <small className="subline">Source {artifact.sourceRevision}</small>
            {Object.entries(artifact.requires).map(([required, digest]) => (
              <small key={required} className="subline mono">
                Requires {required} @ {digest}
              </small>
            ))}
          </Fact>
        ))}
      </Facts>
    </Disclosure>
  );
}
