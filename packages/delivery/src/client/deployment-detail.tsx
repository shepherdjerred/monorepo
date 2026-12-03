import type {
  DeploymentDetail as Detail,
  Principal,
} from "#shared/contract.ts";
import type { DeploymentDetailV2 } from "#shared/model/contract.ts";
import { isTerminal, messageTone } from "./presentation.ts";
import { SelectedArtifacts } from "./artifacts.tsx";
import { FrozenWorkerPool } from "./worker-pool.tsx";
import { FrozenPlatform } from "./frozen-platform.tsx";
import { FrozenControlPlane } from "./frozen-control-plane.tsx";
import {
  PlatformRecovery,
  type RecoveryDecision,
} from "./platform-recovery.tsx";
import { FrozenForumBaseline } from "./forum-baseline.tsx";
import { ContentRecovery } from "./content-recovery.tsx";
import { DeploymentEvidence, StepTimeline } from "./deployment-steps.tsx";
import { explainsFailure } from "./model/deployment-outcome.tsx";
import { Notice } from "#client/components/notices.tsx";
import { Disclosure, Section } from "@shepherdjerred/console-ui";

export function sourceLabel(detail: Detail) {
  const deployment = detail.deployment;
  if (deployment.controlPlaneSnapshot !== null)
    return deployment.controlPlaneSnapshot.source.id;
  return deployment.platformSnapshot === null
    ? deployment.versionSetRevisionId
    : deployment.platformSnapshot.source.id;
}

/**
 * What the deployment froze, each part folded away: a finished deployment is
 * read for what happened, and its inputs are one click below. They open on
 * their own while a human is deciding on exactly these inputs.
 */
function FrozenInputs({ detail }: { detail: Detail }) {
  const { deployment } = detail;
  const reviewing = deployment.status === "awaiting_approval";
  return (
    <>
      <p className="ui-section-body ui-muted">
        Pipeline <span className="mono">{detail.pipeline.id}</span> ·
        configuration <span className="mono">{detail.configuration.id}</span>
      </p>
      {deployment.controlPlaneSnapshot === null ? (
        deployment.platformSnapshot === null ? (
          <SelectedArtifacts version={detail.versionSet} />
        ) : (
          <Disclosure title="Platform release" defaultOpen={reviewing}>
            <FrozenPlatform snapshot={deployment.platformSnapshot} />
          </Disclosure>
        )
      ) : (
        <Disclosure title="Control-plane upgrade" defaultOpen={reviewing}>
          <FrozenControlPlane snapshot={deployment.controlPlaneSnapshot} />
        </Disclosure>
      )}
      {deployment.workerSnapshot !== null && (
        <Disclosure
          title="Worker pool"
          count={deployment.workerSnapshot.versions.length}
          defaultOpen={reviewing}
        >
          <FrozenWorkerPool
            snapshot={deployment.workerSnapshot}
            kind={deployment.kind}
          />
        </Disclosure>
      )}
      <Disclosure title="Pinned pipeline and configuration">
        <pre className="receipt-json">
          <code>
            {JSON.stringify(
              {
                pipeline: detail.pipeline,
                configuration: detail.configuration,
              },
              null,
              2,
            )}
          </code>
        </pre>
      </Disclosure>
    </>
  );
}

/** Everything recorded about one deployment; actions live on the page. */
export function DeploymentRecord({
  detail,
  principal,
  pending,
  onRecoveryDecision,
}: {
  /** Its recovery intents, when read, tell an interrupted step what recovery found. */
  detail: Detail & Partial<Pick<DeploymentDetailV2, "recoveryIntents">>;
  principal: Principal;
  pending: boolean;
  onRecoveryDecision: (decision: RecoveryDecision) => void;
}) {
  const { deployment } = detail;
  // A failed or locked deployment's message and lock are explained at the
  // top of the page; a decision's reason is the approval's own.
  const explained = explainsFailure(deployment);
  const message =
    explained || deployment.message === detail.approval?.reason
      ? null
      : deployment.message;
  return (
    <>
      {message !== null && (
        <Notice tone={messageTone(deployment.status)}>{message}</Notice>
      )}
      {deployment.cancelRequested && !isTerminal(deployment) && (
        <Notice>
          Cancellation requested. Waiting for the next safe boundary.
        </Notice>
      )}
      <PlatformRecovery
        detail={detail}
        principal={principal}
        pending={pending}
        onDecision={onRecoveryDecision}
      />
      <ContentRecovery detail={detail} />
      <FrozenForumBaseline detail={detail} />
      <div className="ui-columns deployment-record">
        <Section title="Steps">
          <StepTimeline detail={detail} />
        </Section>
        <Section title="Evidence">
          <DeploymentEvidence detail={detail} />
        </Section>
      </div>
      <Section title="Frozen inputs">
        <FrozenInputs detail={detail} />
      </Section>
    </>
  );
}
