import { useState } from "react";
import { Link, createRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RouteData } from "#client/routes/route-data.tsx";
import {
  argocdApplicationLink,
  temporalWorkflowLink,
} from "@shepherdjerred/ops-model/tool-links.ts";
import { deliveryWorkflowId } from "#shared/contract.ts";
import type {
  Deployment,
  DeploymentDetail,
  Principal,
} from "#shared/contract.ts";
import type { DeploymentDetailV2 } from "#shared/model/contract.ts";
import { release } from "#client/release-api.ts";
import { prefetchRouteQuery, queries } from "#client/queries.ts";
import { PageHeader } from "#client/components/page-header.tsx";
import { Status } from "#client/components/status.tsx";
import { RelativeTime } from "@shepherdjerred/console-ui";
import { ToolLinks } from "#client/components/links.tsx";
import { ConfirmButton } from "#client/components/confirm-dialog.tsx";
import {
  CliRecoveryCommand,
  deliveryCli,
} from "#client/components/copyable.tsx";
import { ErrorNotice, Notice } from "#client/components/notices.tsx";
import { ApprovalForm } from "#client/forms/approval-form.tsx";
import { DecisionOutcome } from "#client/forms/decision.tsx";
import {
  SupersededNote,
  WhyItFailed,
  headerStatus,
  offersRetry,
} from "#client/model/deployment-outcome.tsx";
import { DeploymentRecord, sourceLabel } from "#client/deployment-detail.tsx";
import { DeploymentModel } from "#client/model/deployment-model.tsx";
import { PlanApproval } from "#client/model/plan-approval.tsx";
import type { RecoveryDecision } from "#client/platform-recovery.tsx";
import { canApprove, canDeploy, isTerminal } from "#client/presentation.ts";
import { Route as rootRoute } from "./root.tsx";
import { revisionLabel } from "#client/components/identifier.tsx";

/** What each decision on a release did, as the page states it afterwards. */
const DECISION_OUTCOMES = {
  approve:
    "Release approved. The deployment is queued and starts once its gates pass.",
  reject: "Release rejected. The deployment is canceled and will not run.",
} as const;

type Action =
  | { kind: "cancel" | "retry" }
  | ({ kind: "recovery-decision" } & RecoveryDecision);

async function perform(detail: DeploymentDetail, action: Action) {
  const id = detail.deployment.id;
  switch (action.kind) {
    case "cancel": {
      return await release.cancel({ id });
    }
    case "retry": {
      return await release.retry({
        id,
        body: {
          requestId: crypto.randomUUID(),
          expectedGeneration: detail.environment.generation,
        },
      });
    }
    case "recovery-decision": {
      await release.decidePlatformRecovery({
        id: action.intentId,
        body: {
          planFingerprint: action.planFingerprint,
          decision: action.decision,
          reason: action.reason,
        },
      });
      return detail.deployment;
    }
  }
}

function links(detail: DeploymentDetail) {
  return [
    ...(detail.deployment.status === "awaiting_approval"
      ? []
      : [temporalWorkflowLink(deliveryWorkflowId(detail.deployment.id))]),
    ...(detail.environment.application === null
      ? []
      : [argocdApplicationLink(detail.environment.application)]),
  ];
}

function DeploymentPage() {
  const { deploymentId } = Route.useParams();
  const query = useQuery(queries.deployment(deploymentId));
  return (
    <RouteData query={query}>
      {(detail) => <DeploymentContent detail={detail} />}
    </RouteData>
  );
}

function DeploymentApproval({
  detail,
  principal,
  onDecided,
}: {
  detail: DeploymentDetailV2;
  principal: Principal;
  onDecided: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const { deployment } = detail;
  const override = detail.approval?.override === true;
  if (deployment.status !== "awaiting_approval") return null;
  if (!canApprove(principal)) {
    return (
      <Notice>
        <p>A human with approval access must review this deployment.</p>
        <CliRecoveryCommand
          heading="CLI command"
          label="Copy approval command"
          command={deliveryCli.approve(deployment.id, override)}
        />
      </Notice>
    );
  }
  return (
    <ApprovalForm
      key={deployment.id}
      deploymentId={deployment.id}
      override={override}
      onDecision={async (decision) => {
        await release.approve({
          id: deployment.id,
          body: { ...decision, override },
        });
        onDecided(DECISION_OUTCOMES[decision.decision]);
        await queryClient.invalidateQueries();
      }}
    />
  );
}

function DeploymentContent({ detail }: { detail: DeploymentDetailV2 }) {
  const { deploymentId } = Route.useParams();
  const identity = useQuery(queries.identity());
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  async function settled(deployment: Deployment) {
    await queryClient.invalidateQueries();
    if (deployment.id !== deploymentId)
      await navigate({
        to: "/deployments/$deploymentId",
        params: { deploymentId: deployment.id },
      });
  }
  const action = useMutation({
    mutationFn: (input: Action) => perform(detail, input),
    onSuccess: settled,
  });
  const { deployment, environment } = detail;
  const principal = identity.data;
  const producerRestorationPending = detail.contentRecoveries.some(
    (intent) =>
      intent.dispatchBarrier !== null && intent.barrierRestoredAt === null,
  );
  // A release a newer acceptance superseded, or recovery settled, is not retried.
  const retryable = offersRetry(detail);
  const status = headerStatus(detail);
  // What the last decision here did; focus moves to it once it is recorded.
  const [outcome, setOutcome] = useState<{
    deploymentId: string;
    text: string;
  } | null>(null);
  function decided(text: string) {
    setOutcome({ deploymentId: deployment.id, text });
  }
  return (
    <>
      <PageHeader
        lead={
          <Link to="/environments/$" params={{ _splat: environment.id }}>
            {environment.id}
          </Link>
        }
        title={`Deployment to ${environment.id}`}
        description={
          <span className="detail-summary">
            {/* Only the status is live: the relative time beside it changes every minute. */}
            <span role="status">
              <Status value={status.value} label={status.label ?? undefined} />
            </span>{" "}
            <span>{deployment.kind}</span>{" "}
            <Link
              to="/versions/$versionSetId"
              params={{ versionSetId: detail.versionSet.id }}
            >
              {sourceLabel(detail) === detail.versionSet.id
                ? `Version set ${revisionLabel(detail.versionSet.revision)}`
                : sourceLabel(detail)}
            </Link>{" "}
            <span>
              requested by {deployment.requestedBy}{" "}
              <RelativeTime value={deployment.createdAt} />
            </span>
          </span>
        }
        actions={<ToolLinks links={links(detail)} look="button" />}
      />
      {outcome?.deploymentId === deployment.id && (
        <DecisionOutcome text={outcome.text} />
      )}
      <WhyItFailed detail={detail} />
      <SupersededNote detail={detail} />
      {action.error !== null && <ErrorNotice error={action.error} />}
      {principal !== undefined && (
        <DeploymentApproval
          detail={detail}
          principal={principal}
          onDecided={decided}
        />
      )}
      {principal !== undefined &&
        canDeploy(principal) &&
        (!isTerminal(deployment) || retryable) && (
          <div className="ui-toolbar action-bar">
            {!isTerminal(deployment) && (
              <ConfirmButton
                label="Request cancellation"
                title="Cancel this deployment?"
                confirmLabel="Request cancellation"
                danger
                pending={action.isPending || deployment.cancelRequested}
                onConfirm={() => {
                  action.mutate({ kind: "cancel" });
                }}
              >
                <p>
                  A queued request stops now. A running one stops at its next
                  safe boundary; external work already started is not undone.
                </p>
              </ConfirmButton>
            )}
            {retryable && (
              <ConfirmButton
                label="Retry as a new deployment"
                title="Retry this release?"
                confirmLabel="Request retry"
                disabled={
                  deployment.recoveryRequired || producerRestorationPending
                }
                pending={action.isPending}
                onConfirm={() => {
                  action.mutate({ kind: "retry" });
                }}
              >
                <p>
                  A new deployment requests the same version set, configuration
                  and pipeline. This one keeps its failed result.
                </p>
              </ConfirmButton>
            )}
          </div>
        )}
      {principal !== undefined && (
        <PlanApproval
          detail={detail}
          principal={principal}
          onDecided={decided}
        />
      )}
      <DeploymentModel detail={detail} />
      {principal !== undefined && (
        <DeploymentRecord
          detail={detail}
          principal={principal}
          pending={action.isPending}
          onRecoveryDecision={(decision) => {
            action.mutate({ kind: "recovery-decision", ...decision });
          }}
        />
      )}
    </>
  );
}

export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: "/deployments/$deploymentId",
  loader: ({ context, params }) => {
    void prefetchRouteQuery(
      context.queryClient,
      queries.deployment(params.deploymentId),
    );
  },
  component: DeploymentPage,
});
