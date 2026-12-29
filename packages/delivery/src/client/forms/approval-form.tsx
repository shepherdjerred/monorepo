import type { SubmitEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button, Section } from "@shepherdjerred/console-ui";
import { Notice, errorMessage } from "#client/components/notices.tsx";
import {
  CliRecoveryCommand,
  deliveryCli,
} from "#client/components/copyable.tsx";
import { ConfirmButton } from "#client/components/confirm-dialog.tsx";
import { DecisionActions, ReasonField, useReason } from "./decision.tsx";

export type Decision = { decision: "approve" | "reject"; reason: string };

/**
 * A native form: the browser enforces the required reason, approval submits
 * it, and rejection asks first. The reason is kept when the server refuses
 * the decision, and the refusal appears in place.
 */
export function ApprovalForm({
  deploymentId,
  override = false,
  onDecision,
}: {
  readonly deploymentId?: string;
  /** The frozen set revision is not eligible; the decision is recorded as an override (H4). */
  override?: boolean;
  onDecision: (decision: Decision) => Promise<void>;
}) {
  const reason = useReason();
  const decide = useMutation({
    mutationFn: (decision: Decision) => onDecision(decision),
  });
  function approve(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (decide.isPending || !reason.require("Record why this release may run"))
      return;
    decide.mutate({ decision: "approve", reason: reason.value });
  }
  return (
    <Section title="Production approval">
      <form className="decision-form" onSubmit={approve}>
        <p className="ui-section-body">
          Approval applies to this exact release, configuration, pipeline, and
          frozen worker pool or saved platform plan when present.
        </p>
        {override && (
          <Notice>
            This deploy asked for an override: its set revision is not eligible
            for an ordinary deploy, so approving it is recorded as an override.
          </Notice>
        )}
        {decide.error !== null && (
          <Notice tone="error" role="alert">
            {errorMessage(decide.error)}
          </Notice>
        )}
        <div className="form-fields">
          <ReasonField
            reason={reason}
            placeholder="Record the reason for your decision"
          />
        </div>
        <DecisionActions pending={decide.isPending}>
          <Button
            type="submit"
            variant="primary"
            aria-disabled={decide.isPending ? true : undefined}
          >
            {override ? "Approve override" : "Approve release"}
          </Button>
          <ConfirmButton
            label="Reject"
            title="Reject this release?"
            confirmLabel="Reject release"
            danger
            pending={decide.isPending}
            check={() => reason.require("Record why this release is rejected")}
            onConfirm={() => {
              decide.mutate({ decision: "reject", reason: reason.value });
            }}
          >
            <p>
              The deployment is canceled and never runs. Request a new
              deployment to release this version later.
            </p>
          </ConfirmButton>
        </DecisionActions>
      </form>
      {deploymentId !== undefined && (
        <div className="ui-section-body">
          <CliRecoveryCommand
            heading="Or approve via CLI"
            label="Copy approval command"
            command={deliveryCli.approve(deploymentId, override)}
          />
        </div>
      )}
    </Section>
  );
}
