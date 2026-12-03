import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { DeliveryClientError } from "#shared/client.ts";
import type { Deployment } from "#shared/contract.ts";
import { queries } from "#client/queries.ts";
import { Status } from "#client/components/status.tsx";
import { Notice, errorMessage } from "#client/components/notices.tsx";
import {
  DeploymentLink,
  SetRevision,
  type RevisionNumbers,
} from "./selection-facts.tsx";
import {
  blockingDeploymentId,
  inFlightStatus,
  inFlightWords,
  type Blocker,
} from "./environment-status.ts";
import { waitingPlan } from "./view.ts";

/**
 * Whether the deployment in flight is a running OpenTofu deployment whose
 * saved plan waits for a human. Only that deployment's detail says so, and
 * it is read only for a running deployment of a tofu recipe.
 */
export function usePlanWaiting(blocker: Blocker | null, recipeKind: string) {
  const lead = blocker?.kind === "in-flight" ? blocker.deployment : null;
  const detail = useQuery({
    ...queries.deployment(lead?.id ?? ""),
    enabled: lead?.status === "running" && recipeKind === "tofu",
  });
  return (
    lead?.status === "running" &&
    detail.data !== undefined &&
    waitingPlan(detail.data) !== null
  );
}

/** Why a request cannot be made here now, with a link to the deployment in the way. */
export function BlockedReason({
  blocker,
  planWaiting,
}: {
  blocker: Blocker;
  planWaiting: boolean;
}) {
  const link = <DeploymentLink id={blockingDeploymentId(blocker)} short />;
  switch (blocker.kind) {
    case "locked": {
      return (
        <>
          Deployment {link} failed and needs recovery, so this environment is
          locked. Requests are refused until it has been checked.
        </>
      );
    }
    case "in-flight": {
      return (
        <>
          Deployment {link} is{" "}
          {inFlightWords(blocker.deployment.status, planWaiting)}. Requests are
          refused until it finishes or is canceled.
        </>
      );
    }
    case "held": {
      return (
        <>
          Deployment {link} holds this environment. Requests are refused until
          it finishes.
        </>
      );
    }
  }
}

/** The id of the page's one notice that says why requests are refused. */
export const REFUSAL_ID = "environment-refusal";

/**
 * Whether every request on the page is refused for a shared reason: the
 * identity may only read, or a deployment is in flight or has locked the
 * environment. The request form, the rebind and every rollback share it, so
 * the page says it once (`EnvironmentNotice`) and each disabled button
 * points there instead of repeating it.
 */
export function requestsRefused({
  permitted,
  blocker,
}: {
  permitted: boolean;
  blocker: Blocker | null;
}) {
  return !permitted || blocker !== null;
}

const READ_ONLY = "Your identity has read-only access.";

/**
 * Why requests are refused, in one sentence beside a disabled request
 * button: the deployment in the way, or a read-only identity.
 */
export function RefusalReason({
  blocker,
  planWaiting,
}: {
  blocker: Blocker | null;
  planWaiting: boolean;
}) {
  return blocker === null ? (
    <>{READ_ONLY} Requests are refused.</>
  ) : (
    <BlockedReason blocker={blocker} planWaiting={planWaiting} />
  );
}

/**
 * The page's state under its title, and the one place it says requests are
 * refused: a locked environment as an error, a deployment in flight or a
 * read-only identity as information, and nothing while requests can be made.
 */
export function EnvironmentNotice({
  blocker,
  planWaiting,
  permitted = true,
}: {
  blocker: Blocker | null;
  planWaiting: boolean;
  permitted?: boolean;
}) {
  if (!requestsRefused({ permitted, blocker })) return null;
  if (blocker === null)
    return (
      <Notice tone="info" id={REFUSAL_ID} name="environment">
        {READ_ONLY} Requesting a release, rebinding and rolling back are
        refused.
      </Notice>
    );
  const link = <DeploymentLink id={blockingDeploymentId(blocker)} short />;
  if (blocker.kind === "locked")
    return (
      <Notice tone="error" id={REFUSAL_ID} name="environment">
        <p>
          <strong>Recovery required:</strong> deployment {link} failed and this
          environment is locked.
        </p>
        <p>
          A change may still be running outside Delivery. It must be checked
          before this environment unlocks; until then new requests and rollbacks
          are refused.
          {permitted ? "" : ` ${READ_ONLY}`}
        </p>
      </Notice>
    );
  return (
    <Notice tone="info" id={REFUSAL_ID} name="environment">
      <strong>In flight:</strong> deployment {link}{" "}
      {blocker.kind === "held"
        ? "holds this environment."
        : `is ${inFlightWords(blocker.deployment.status, planWaiting)}${blocker.behind > 0 ? ` and ${String(blocker.behind)} more wait behind it` : ""}.`}{" "}
      Requests, rebinds and rollbacks are refused until it finishes or is
      canceled.{permitted ? "" : ` ${READ_ONLY}`}
    </Notice>
  );
}

/**
 * With nothing in flight, the newest release when it failed and nothing
 * accepted it since: the environment does not run what it was last asked to.
 */
function NewestFailed({
  newest,
  revisions,
}: {
  newest: Deployment;
  revisions: RevisionNumbers;
}) {
  return (
    <>
      Nothing in flight ·{" "}
      <Link
        to="/deployments/$deploymentId"
        params={{ deploymentId: newest.id }}
        className="environment-in-flight"
      >
        <Status
          value="failed"
          label={
            <>
              newest release{" "}
              {newest.platformSnapshot === null && (
                <>
                  <SetRevision
                    id={newest.versionSetRevisionId}
                    revisions={revisions}
                  />{" "}
                </>
              )}
              failed
            </>
          }
        />
      </Link>
    </>
  );
}

/** The summary line's last part: the lock, the deployment in flight, the newest failure, or nothing. */
export function InFlightSummary({
  blocker,
  planWaiting,
  environmentId,
  revisions,
  newest,
}: {
  blocker: Blocker | null;
  planWaiting: boolean;
  environmentId: string;
  revisions: RevisionNumbers;
  /** The environment's newest deployment, when it failed and nothing accepted it since. */
  newest?: Deployment | null;
}) {
  if (blocker === null)
    return newest === undefined || newest === null ? (
      "Nothing in flight"
    ) : (
      <NewestFailed newest={newest} revisions={revisions} />
    );
  if (blocker.kind === "held")
    return (
      <>
        In flight: deployment <DeploymentLink id={blocker.deploymentId} short />
      </>
    );
  const { deployment } = blocker;
  const link = (status: string, label: ReactNode) => (
    <Link
      to="/deployments/$deploymentId"
      params={{ deploymentId: deployment.id }}
      className="environment-in-flight"
    >
      <Status value={status} label={label} />
    </Link>
  );
  if (blocker.kind === "locked") return link("failed", "Recovery required");
  return (
    <>
      In flight:{" "}
      {link(
        inFlightStatus(deployment.status, planWaiting),
        <>
          {deployment.kind}{" "}
          {deployment.platformSnapshot === null && (
            <>
              <SetRevision
                id={deployment.versionSetRevisionId}
                revisions={revisions}
              />{" "}
            </>
          )}
          {inFlightWords(deployment.status, planWaiting)}
        </>,
      )}
      {blocker.behind > 0 && (
        <>
          {" "}
          and{" "}
          <Link to="/deployments" search={{ environment: environmentId }}>
            {blocker.behind} more
          </Link>
        </>
      )}
    </>
  );
}

/**
 * A refused request in words, without the server's error code. A conflict
 * names the deployment in the way once the page knows it.
 */
export function RequestError({
  error,
  blocker,
  planWaiting,
  id,
}: {
  error: unknown;
  blocker: Blocker | null;
  planWaiting: boolean;
  id?: string;
}) {
  const conflict =
    error instanceof DeliveryClientError && error.code === "CONFLICT";
  return (
    <Notice tone="error" role="alert" {...(id === undefined ? {} : { id })}>
      {errorMessage(error)}
      {conflict && blocker !== null && (
        <>
          {" "}
          <BlockedReason blocker={blocker} planWaiting={planWaiting} />
        </>
      )}
    </Notice>
  );
}
