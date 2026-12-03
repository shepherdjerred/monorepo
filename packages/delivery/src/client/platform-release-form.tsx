import { useState, type SubmitEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { delivery } from "./api.ts";
import type {
  Environment,
  Overview,
  Principal,
  CreatePlatformDeployment,
} from "#shared/contract.ts";
import type { Blocker } from "#client/model/environment-status.ts";
import {
  REFUSAL_ID,
  RequestError,
} from "#client/model/environment-notices.tsx";
import { TofuStackSchema } from "@shepherdjerred/ops-model/platform-policy.ts";
import { Notice } from "#client/components/notices.tsx";
import { Button, Field, Section } from "@shepherdjerred/console-ui";

type Props = {
  environment: Environment;
  overview: Overview;
  principal: Principal;
  /** What stops this environment from taking a request now. */
  blocker: Blocker | null;
  planWaiting: boolean;
  onDeployment: (id: string) => Promise<void>;
};

export function PlatformReleaseForm(props: Props) {
  if (props.environment.id === "gitops/root")
    return (
      <Section title="Platform release request">
        <Notice tone="info">
          The root release is retired. Each service&apos;s environment owns its
          Applications, and ordering is a prerequisite edge.
        </Notice>
      </Section>
    );
  return <TofuReleaseForm {...props} />;
}

function TofuReleaseForm({
  environment,
  overview,
  principal,
  blocker,
  planWaiting,
  onDeployment,
}: Props) {
  const stack = TofuStackSchema.parse(
    environment.id.slice("gitops/tofu:".length),
  );
  const [action, setAction] = useState<"tofu-plan" | "tofu-apply">("tofu-plan");
  const [selected, setSelected] = useState("");
  const queryClient = useQueryClient();
  const request = useMutation({
    mutationFn: (input: CreatePlatformDeployment) =>
      delivery.createPlatformDeployment(input),
    onSuccess: async (deployment) => {
      await queryClient.invalidateQueries();
      await onDeployment(deployment.id);
    },
  });
  const sources = overview.builds.filter(
    (build) =>
      build.serviceId === "gitops" &&
      build.status === "verified" &&
      build.platformChanges?.tofuStacks.includes(stack) === true,
  );
  const plans = overview.deployments.filter(
    (deployment) =>
      deployment.environmentId === environment.id &&
      deployment.kind === "tofu-plan" &&
      deployment.status === "succeeded",
  );
  function submit(event: SubmitEvent) {
    event.preventDefault();
    const common = {
      requestId: crypto.randomUUID(),
      environmentId: environment.id,
      expectedGeneration: environment.generation,
    };
    request.mutate(
      action === "tofu-plan"
        ? { ...common, kind: action, sourceBuildId: selected }
        : { ...common, kind: action, planDeploymentId: selected },
    );
  }
  return (
    <Section title="Platform release request">
      <p className="ui-section-body">
        OpenTofu stack <strong>{stack}</strong>. Request immutable source and
        original artifacts. Saved-plan application uses the existing native
        state lock, exact state identity and plan digest; it never replans.
      </p>
      {request.error !== null && (
        <RequestError
          error={request.error}
          blocker={blocker}
          planWaiting={planWaiting}
        />
      )}
      <form className="request-form" onSubmit={submit}>
        <div className="form-fields form-grid">
          <Field label="Operation">
            {(control) => (
              <select
                {...control}
                value={action}
                onChange={(event) => {
                  setAction(
                    event.target.value === "tofu-apply"
                      ? "tofu-apply"
                      : "tofu-plan",
                  );
                  setSelected("");
                }}
              >
                <option value="tofu-plan">Prepare read-only plan</option>
                <option value="tofu-apply">Apply exact successful plan</option>
              </select>
            )}
          </Field>
          <Field
            label={
              action === "tofu-apply"
                ? "Successful plan deployment"
                : "Qualified source build"
            }
          >
            {(control) => (
              <select
                {...control}
                required
                value={selected}
                onChange={(event) => {
                  setSelected(event.target.value);
                }}
              >
                <option value="">Choose exact input</option>
                {action === "tofu-apply"
                  ? plans.map((plan) => (
                      <option key={plan.id} value={plan.id}>
                        {plan.id}
                      </option>
                    ))
                  : sources.map((build) => (
                      <option key={build.id} value={build.id}>
                        {build.sourceRevision.slice(0, 12)} · {build.id}
                      </option>
                    ))}
              </select>
            )}
          </Field>
        </div>
        {!principal.scopes.includes("deploy") && (
          <Notice>
            Deployment access is required to request platform operations.
          </Notice>
        )}
        <div className="ui-form-actions">
          <Button
            type="submit"
            variant="primary"
            disabled={
              request.isPending ||
              selected === "" ||
              blocker !== null ||
              !principal.scopes.includes("deploy")
            }
            aria-describedby={blocker === null ? undefined : REFUSAL_ID}
          >
            Request exact operation
          </Button>
        </div>
      </form>
    </Section>
  );
}
