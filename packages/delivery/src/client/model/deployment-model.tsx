import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import type {
  ApprovalV2,
  DeploymentDetailV2,
  RecoveryIntentV2,
} from "#shared/model/contract.ts";
import { queries } from "#client/queries.ts";
import { Status } from "#client/components/status.tsx";
import { revisionLabel } from "#client/components/identifier.tsx";
import { Chip, RelativeTime } from "@shepherdjerred/console-ui";
import { specializedRecoveryShown } from "./view.ts";
import {
  DeploymentLink,
  QueryPanel,
  SelectionFacts,
  deploymentRevisions,
} from "./selection-facts.tsx";
import { Fact, Facts } from "#client/components/facts.tsx";
import { Notice } from "#client/components/notices.tsx";

function FrozenSelection({ detail }: { detail: DeploymentDetailV2 }) {
  const { deployment } = detail;
  return (
    <section className="panel" aria-labelledby="selection-heading">
      <h2 id="selection-heading">Selection</h2>
      {deployment.selection === null ? (
        <p className="empty">This deployment froze no selection.</p>
      ) : (
        <SelectionFacts
          selection={deployment.selection}
          revisions={deploymentRevisions(detail)}
        />
      )}
      {deployment.restoredDeploymentId !== null && (
        <p>
          Restores the selection accepted by{" "}
          <DeploymentLink id={deployment.restoredDeploymentId} />.
        </p>
      )}
      {deployment.monitorState !== null && (
        <p>
          Monitor <Status value={deployment.monitorState} />
        </p>
      )}
    </section>
  );
}

function PreviousSelection({ previousId }: { previousId: string | null }) {
  const previous = useQuery({
    ...queries.deployment(previousId ?? ""),
    enabled: previousId !== null,
  });
  if (previousId === null)
    return (
      <section className="panel" aria-labelledby="previous-heading">
        <h2 id="previous-heading">Previous accepted selection</h2>
        <p className="empty">
          None: the environment had no accepted selection when this deployment
          was requested.
        </p>
      </section>
    );
  return (
    <QueryPanel
      id="previous"
      title="Previous accepted selection"
      query={previous}
    >
      {(detail) => (
        <>
          {detail.deployment.selection === null ? (
            <p className="empty">That deployment froze no selection.</p>
          ) : (
            <SelectionFacts
              selection={detail.deployment.selection}
              revisions={deploymentRevisions(detail)}
            />
          )}
          <p>
            Accepted by{" "}
            <DeploymentLink
              id={previousId}
              label={`the ${detail.deployment.kind} of ${revisionLabel(detail.versionSet.revision)}`}
            />
            , requested by {detail.deployment.requestedBy}{" "}
            <RelativeTime value={detail.deployment.createdAt} />
          </p>
        </>
      )}
    </QueryPanel>
  );
}

/** The approval of the frozen selection (4.13), including expiry and override. */
function ApprovalRecord({ approval }: { approval: ApprovalV2 }) {
  return (
    <section className="panel" aria-labelledby="approval-heading">
      <h2 id="approval-heading">Approval</h2>
      <p className="detail-summary">
        <Status value={approval.status} />
        {approval.override && <Chip severity="info">Override</Chip>}
      </p>
      <Facts>
        <Fact label="Approver">{approval.actor ?? "Not decided"}</Fact>
        <Fact label="Requested">
          <RelativeTime value={approval.createdAt} />
        </Fact>
        <Fact label="Settled">
          {approval.decidedAt === null ? (
            "Pending"
          ) : (
            <RelativeTime value={approval.decidedAt} />
          )}
        </Fact>
        {approval.reason !== null && (
          <Fact label="Reason">{approval.reason}</Fact>
        )}
      </Facts>
      {approval.status === "expired" && (
        <Notice>
          This approval expired: the environment&apos;s binding generation moved
          after the request, so it no longer binds the frozen selection.
        </Notice>
      )}
      {approval.override && (
        <p className="muted">
          The frozen set revision is not eligible for an ordinary deploy, so a
          decision is recorded as an override.
        </p>
      )}
    </section>
  );
}

function RecoveryIntents({
  intents,
  recoveryRequired,
}: {
  intents: RecoveryIntentV2[];
  recoveryRequired: boolean;
}) {
  if (!recoveryRequired && intents.length === 0) return null;
  return (
    <section className="panel" aria-labelledby="intents-heading">
      <h2 id="intents-heading">Recovery intents</h2>
      {intents.length === 0 ? (
        <p className="empty">
          No inspection has been requested. An administrator creates a recovery
          intent; the deployment keeps its locks until an independent reader
          settles one.
        </p>
      ) : (
        <ol className="intents">
          {intents
            .toSorted((left, right) => left.sequence - right.sequence)
            .map((intent) => (
              <li key={intent.id}>
                <Link to="/recovery-intents/$" params={{ _splat: intent.id }}>
                  Intent {intent.sequence}
                </Link>{" "}
                <Status value={intent.outcome} /> {intent.kind}
                {intent.step !== null && ` · step ${intent.step}`} ·{" "}
                <RelativeTime value={intent.createdAt} />
              </li>
            ))}
        </ol>
      )}
    </section>
  );
}

/** What a deployment froze and moved away from, its approval and recovery (4.9, 4.13, 4.15). */
export function DeploymentModel({ detail }: { detail: DeploymentDetailV2 }) {
  return (
    <>
      <div className="detail-grid">
        <FrozenSelection detail={detail} />
        <PreviousSelection
          previousId={detail.deployment.previousAcceptedDeploymentId}
        />
      </div>
      {detail.approval !== null && (
        <ApprovalRecord approval={detail.approval} />
      )}
      <RecoveryIntents
        intents={detail.recoveryIntents.filter(
          // A specialized panel shows its intent with native evidence; a
          // shape it does not render, such as a model Tofu recipe's platform
          // recovery, stays listed here.
          (intent) => !specializedRecoveryShown(detail, intent.kind),
        )}
        recoveryRequired={
          detail.deployment.recoveryRequired &&
          !(
            specializedRecoveryShown(detail, "platform") &&
            detail.platformRecoveries.length > 0
          ) &&
          !(
            specializedRecoveryShown(detail, "content") &&
            detail.contentRecoveries.length > 0
          )
        }
      />
    </>
  );
}
