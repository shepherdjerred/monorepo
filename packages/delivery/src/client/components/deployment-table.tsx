import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { State } from "@shepherdjerred/console-ui";
import type { DeploymentListItem } from "#shared/hub/hub-contract.ts";
import {
  Identifier,
  Revision,
  revisionLabel,
  shortIdentifier,
} from "./identifier.tsx";
import { Status, statusLabel } from "./status.tsx";
import { CatalogName, type CatalogNames } from "./catalog-name.tsx";
import {
  RelativeTime,
  formatRelative,
  useNow,
} from "@shepherdjerred/console-ui";

/** What a deployment releases, as people say it: `r274`, or the source build's short id. */
export function releaseLabel(deployment: DeploymentListItem) {
  return deployment.platformSnapshot === null
    ? revisionLabel(deployment.versionSetRevision)
    : `build ${shortIdentifier(deployment.platformSnapshot.source.id)}`;
}

/**
 * What a deployment releases: a platform release names its source build, and
 * every other kind names its set revision by number.
 */
function Release({ deployment }: { deployment: DeploymentListItem }) {
  if (deployment.platformSnapshot !== null)
    return (
      <Link
        to="/builds/$"
        params={{ _splat: deployment.platformSnapshot.source.id }}
        aria-label={`Source build ${deployment.platformSnapshot.source.id}`}
      >
        <Identifier value={deployment.platformSnapshot.source.id} />
      </Link>
    );
  return (
    <Link
      to="/versions/$versionSetId"
      params={{ versionSetId: deployment.versionSetRevisionId }}
      aria-label={`Version set ${revisionLabel(deployment.versionSetRevision)}`}
    >
      <Revision
        revision={deployment.versionSetRevision}
        id={deployment.versionSetRevisionId}
      />
    </Link>
  );
}

/** A deployment's status, and that its target waits for an operator when it does. */
export function DeploymentStatus({
  status,
  recoveryRequired,
}: {
  status: string;
  recoveryRequired: boolean;
}) {
  return (
    <Status
      value={status}
      label={
        recoveryRequired
          ? `${statusLabel(status)} · recovery required`
          : undefined
      }
    />
  );
}

/**
 * An environment as the link shows it, its id in parentheses when the name
 * differs: a link's spoken name starts with the words in sight (WCAG 2.5.3).
 */
function shownAs(name: string, slug: string) {
  return name === slug ? slug : `${name} (${slug})`;
}

function Row({
  deployment,
  showEnvironment,
  names,
}: {
  deployment: DeploymentListItem;
  showEnvironment: boolean;
  names: CatalogNames | undefined;
}) {
  const at = useNow();
  const what = `${deployment.kind} ${releaseLabel(deployment)}`;
  const environment =
    names?.environment(deployment.environmentId) ?? deployment.environmentId;
  const name: ReactNode = showEnvironment ? (
    <CatalogName name={environment} slug={deployment.environmentId} />
  ) : (
    deployment.kind
  );
  return (
    <tr>
      <th scope="row" data-wrap>
        <Link
          to="/deployments/$deploymentId"
          params={{ deploymentId: deployment.id }}
          aria-label={`Deployment${
            showEnvironment
              ? ` to ${shownAs(environment, deployment.environmentId)}`
              : ""
          }, ${what}, ${formatRelative(deployment.createdAt, at)}`}
        >
          {name}
        </Link>
        {showEnvironment && <small>{deployment.kind}</small>}
      </th>
      <td data-label="Status">
        <DeploymentStatus
          status={deployment.status}
          recoveryRequired={deployment.recoveryRequired}
        />
      </td>
      <td data-label="Release">
        <Release deployment={deployment} />
      </td>
      <td data-label="Requested" data-wrap>
        <div>
          <RelativeTime value={deployment.createdAt} />
          <small>{deployment.requestedBy}</small>
        </div>
      </td>
    </tr>
  );
}

/**
 * Deployments newest first. A page already scoped to one environment omits
 * it, and each row is named by its kind instead. Narrow, each row stacks
 * under its own labels.
 */
export function DeploymentTable({
  deployments,
  empty,
  showEnvironment = true,
  names,
  bleed = "panel",
}: {
  deployments: DeploymentListItem[];
  empty: string;
  showEnvironment?: boolean;
  /** The catalog's names, so an environment reads as the overview names it. */
  names?: CatalogNames;
  /** What holds the table: a padded `panel` it runs across, or an `inline` section. */
  bleed?: "panel" | "inline";
}) {
  if (deployments.length === 0)
    return (
      <div className={bleed === "inline" ? undefined : "bleed-panel"}>
        <State kind="empty">{empty}</State>
      </div>
    );
  return (
    <div className={bleed === "inline" ? undefined : "bleed-panel"}>
      <div className="ui-table-scroll">
        <table className="ui-table" data-stack>
          <thead>
            <tr>
              <th scope="col">{showEnvironment ? "Deployment" : "Kind"}</th>
              <th scope="col">Status</th>
              <th scope="col">Release</th>
              <th scope="col">Requested</th>
            </tr>
          </thead>
          <tbody>
            {deployments.map((deployment) => (
              <Row
                key={deployment.id}
                deployment={deployment}
                showEnvironment={showEnvironment}
                names={names}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
