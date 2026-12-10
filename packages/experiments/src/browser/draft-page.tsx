import {
  Button,
  FormActions,
  HeaderBar,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import type { SubmitEvent } from "react";
import { RouterLink } from "@shepherdjerred/console-client";
import { useNavigate } from "@tanstack/react-router";

import type { Experiment } from "@shepherdjerred/experiments/contract";
import { experimentListQuery, useExperimentMutation } from "./api.ts";
import { PlanFields, TextInput, fieldText, readPlan } from "./fields.tsx";
import {
  EXPERIMENTS_PATH,
  ExperimentLoadError,
  ExperimentRefreshWarning,
  FormError,
  experimentPath,
} from "./presentation.tsx";

export function DraftForm({
  api,
  experiment,
  onSaved,
  onCancel,
}: {
  readonly api: string;
  readonly experiment?: Experiment;
  readonly onSaved?: () => void;
  readonly onCancel?: () => void;
}) {
  const navigate = useNavigate();
  const mutation = useExperimentMutation(api);
  const path =
    experiment === undefined ? "" : "/" + encodeURIComponent(experiment.id);

  function save(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const reviewDate = fieldText(form, "reviewDate");
    const fields = {
      title: fieldText(form, "title"),
      owner: fieldText(form, "owner"),
      plan: readPlan(form),
    };
    if (experiment === undefined) {
      mutation.mutate(
        {
          method: "POST",
          body: { ...fields, ...(reviewDate === "" ? {} : { reviewDate }) },
        },
        {
          onSuccess: (record) => {
            void navigate({ href: experimentPath(record.id), replace: true });
          },
        },
      );
    } else {
      mutation.mutate(
        {
          method: "PATCH",
          path,
          body: {
            ...fields,
            expectedRevision: experiment.revision,
            reviewDate: reviewDate || null,
          },
        },
        {
          onSuccess: () => {
            onSaved?.();
          },
        },
      );
    }
  }

  return (
    <form
      className="experiments-form"
      action={api + path}
      method="post"
      onSubmit={save}
      aria-label="Experiment draft"
    >
      <FormError error={mutation.error} />
      <TextInput
        label="Title"
        name="title"
        required
        maxLength={200}
        defaultValue={experiment?.title}
      />
      <TextInput
        label="Owner"
        name="owner"
        required
        maxLength={200}
        defaultValue={experiment?.owner}
      />
      <TextInput
        label="Review date"
        name="reviewDate"
        type="date"
        hint="The review queue uses Pacific Time."
        defaultValue={experiment?.reviewDate ?? ""}
      />
      <PlanFields
        {...(experiment === undefined ? {} : { plan: experiment.plan })}
      />
      <FormActions
        submit={experiment === undefined ? "Save draft" : "Save changes"}
        pending={mutation.isPending}
        cancel={
          <>
            {experiment === undefined && (
              <RouterLink href={EXPERIMENTS_PATH}>Cancel</RouterLink>
            )}
            {onCancel !== undefined && (
              <Button
                type="button"
                onClick={onCancel}
                disabled={mutation.isPending}
              >
                Cancel
              </Button>
            )}
          </>
        }
        status={
          mutation.isSuccess ? (
            <span role="status">Draft saved.</span>
          ) : undefined
        }
      />
    </form>
  );
}

export function NewExperimentPage({ api }: { readonly api: string }) {
  const listQuery = useQuery(experimentListQuery(api, "all", ""));
  const access = Loaded.fromQueryOutcome(listQuery);

  function retry(): void {
    void listQuery.refetch();
  }

  return (
    <main id="main" className="experiments-page">
      <HeaderBar title="New experiment" titleId="main-heading" focusOnMount />
      <Section title="Draft experiment">
        <LoadingBlock
          values={{ access }}
          fallback={<State kind="loading">Verifying access…</State>}
          renderError={(errors) => (
            <ExperimentLoadError
              errors={errors}
              fetching={access.fetching}
              retry={retry}
            />
          )}
        >
          {(_, meta) => (
            <div className="ui-section-body">
              <ExperimentRefreshWarning
                errors={meta.errors}
                fetching={meta.fetching}
                retry={retry}
              />
              <p>
                Write down the change you want to try and how you’ll decide
                whether it worked.
              </p>
              <DraftForm api={api} />
            </div>
          )}
        </LoadingBlock>
      </Section>
    </main>
  );
}
