import { Fact, Facts } from "#client/components/facts.tsx";
import {
  CliRecoveryCommand,
  deliveryCli,
} from "#client/components/copyable.tsx";
import { useState } from "react";
import {
  TofuStackSchema,
  tofuStackPolicy,
} from "@shepherdjerred/ops-model/platform-policy.ts";
import type {
  DeploymentDetail,
  Principal,
  PlatformRecoveryIntent,
} from "#shared/contract.ts";
import { Status } from "#client/components/status.tsx";
import { Deadline } from "#client/components/moment.tsx";
import { canApprove } from "./presentation.ts";
import { Notice } from "#client/components/notices.tsx";
import {
  Button,
  Disclosure,
  Field,
  Section,
  State,
} from "@shepherdjerred/console-ui";

export type RecoveryDecision = {
  intentId: string;
  planFingerprint: string;
  decision: "approved" | "rejected";
  reason: string;
};
function RecoveryPlan({
  intent,
  principal,
  pending,
  onDecision,
}: {
  intent: PlatformRecoveryIntent;
  principal: Principal;
  pending: boolean;
  onDecision: (decision: RecoveryDecision) => void;
}) {
  const [reason, setReason] = useState("");
  const plan = intent.planReceipt;
  if (plan === null) return null;
  const stack = TofuStackSchema.safeParse(plan.stack);
  const reviewed =
    stack.success && tofuStackPolicy(stack.data).mode === "reviewed-plan";
  return (
    <>
      <Facts>
        <Fact label="Recovery plan digest" mono>
          {plan.planDigest}
          <small className="subline">
            Fingerprint {intent.planFingerprint}
          </small>
        </Fact>
        <Fact label="State identity" mono>
          {plan.state.lineage}
          <small className="subline">Serial {plan.state.serial}</small>
        </Fact>
        <Fact label="Plan changes">
          Create {plan.changes.create} · update {plan.changes.update} · delete{" "}
          {plan.changes.delete} · replace {plan.changes.replace} · import{" "}
          {plan.changes.import ?? "unknown"}
        </Fact>
        <Fact label="Original recovery plan Job" mono>
          {plan.nativeJob.name}
          <small className="subline">UID {plan.nativeJob.uid}</small>
          <small className="subline">{plan.nativeJob.specFingerprint}</small>
        </Fact>
        <Fact label="Expiration">
          <Deadline value={plan.expiresAt} />
        </Fact>
      </Facts>
      {intent.planApproval === null ? (
        reviewed &&
        intent.status === "pending" &&
        canApprove(principal) &&
        intent.planFingerprint !== null ? (
          <form
            className="decision-form"
            onSubmit={(event) => {
              event.preventDefault();
            }}
          >
            <div className="form-fields">
              <Field label="Recovery approval reason">
                {(control) => (
                  <input
                    {...control}
                    value={reason}
                    onChange={(event) => {
                      setReason(event.target.value);
                    }}
                  />
                )}
              </Field>
            </div>
            <div className="ui-form-actions">
              {(["approved", "rejected"] as const).map((decision) => (
                <Button
                  key={decision}
                  type="button"
                  variant={decision === "approved" ? "primary" : "default"}
                  disabled={pending || reason.trim() === ""}
                  onClick={() => {
                    if (intent.planFingerprint !== null)
                      onDecision({
                        intentId: intent.id,
                        planFingerprint: intent.planFingerprint,
                        decision,
                        reason: reason.trim(),
                      });
                  }}
                >
                  {decision === "approved"
                    ? "Approve exact recovery plan"
                    : "Reject recovery plan"}
                </Button>
              ))}
            </div>
          </form>
        ) : stack.success ? (
          <p className="ui-section-body">
            {reviewed
              ? "Exact plan requires a trusted human decision."
              : "Existing automatic stack policy applies to this exact saved plan."}
          </p>
        ) : null
      ) : (
        <p className="ui-section-body">
          Plan {intent.planApproval.decision} by {intent.planApproval.actorId}:{" "}
          {intent.planApproval.reason}
        </p>
      )}
    </>
  );
}
export function PlatformRecovery({
  detail,
  principal,
  pending,
  onDecision,
}: {
  detail: DeploymentDetail;
  principal: Principal;
  pending: boolean;
  onDecision: (decision: RecoveryDecision) => void;
}) {
  if (
    detail.deployment.platformSnapshot === null &&
    detail.deployment.controlPlaneSnapshot === null
  )
    return null;
  return (
    <Section title="Independent infrastructure recovery">
      {detail.deployment.recoveryRequired && (
        <Notice>
          <p>
            The failed result is preserved. Native operations and exact target
            settlement must be independently verified before ownership is
            released.
          </p>
          <CliRecoveryCommand
            label="Copy platform recovery command"
            command={deliveryCli.platformRecover(
              detail.deployment.id,
              detail.environment.generation,
            )}
          />
        </Notice>
      )}
      {detail.platformRecoveries.length === 0 ? (
        <State kind="empty">
          No independent infrastructure recovery requested.
        </State>
      ) : (
        detail.platformRecoveries.map((intent) => (
          <article key={intent.id} className="intent">
            <p className="intent-head">
              <strong className="mono">{intent.id}</strong>
              <Status value={intent.status} />
            </p>
            <p>{intent.reason}</p>
            <p className="mono">
              Environment generation {intent.expectedEnvironmentGeneration}
              <small className="subline">
                Snapshot {intent.snapshotFingerprint}
              </small>
            </p>
            <RecoveryPlan
              intent={intent}
              principal={principal}
              pending={pending}
              onDecision={onDecision}
            />
            <Disclosure title="Native recovery checkpoints">
              <pre className="receipt-json">
                {JSON.stringify(intent.nativeReceipts, null, 2)}
              </pre>
            </Disclosure>
            {intent.message !== null && <p>{intent.message}</p>}
          </article>
        ))
      )}
    </Section>
  );
}
