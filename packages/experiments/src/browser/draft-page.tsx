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
import { useState, type SubmitEvent, type SyntheticEvent } from "react";
import { RouterLink } from "@shepherdjerred/console-client";
import { useNavigate } from "@tanstack/react-router";

import type {
  Experiment,
  ExperimentPlan,
} from "@shepherdjerred/experiments/contract";
import {
  experimentListQuery,
  useExperimentMutation,
  useExperimentsApi,
} from "./api.ts";
import { PlanFields, TextInput, fieldText, readPlan } from "./fields.tsx";
import { formDrafts } from "./form-drafts.tsx";
import {
  EXPERIMENTS_PATH,
  PLAN_FIELDS,
  ExperimentLoadError,
  ExperimentRefreshWarning,
  FormError,
  experimentPath,
  experimentRef,
} from "./presentation.tsx";

function draftBaseline(experiment?: Experiment): Record<string, string> {
  const baseline: Record<string, string> = {
    title: experiment?.title ?? "",
    owner: experiment?.owner ?? "",
    reviewDate: experiment?.reviewDate ?? "",
  };
  for (const { name } of PLAN_FIELDS) {
    baseline[name] = experiment?.plan[name] ?? "";
  }
  return baseline;
}

function mergePlanDraft(
  plan: ExperimentPlan | undefined,
  draft: Readonly<Record<string, string>> | undefined,
): ExperimentPlan | undefined {
  if (draft === undefined) return plan;
  const pick = (field: keyof ExperimentPlan): string =>
    draft[field] ?? plan?.[field] ?? "";
  return {
    change: pick("change"),
    hypothesis: pick("hypothesis"),
    scope: pick("scope"),
    successCriteria: pick("successCriteria"),
    measurementMethod: pick("measurementMethod"),
    baseline: pick("baseline"),
    guardrails: pick("guardrails"),
  };
}

function draftDefaults(
  experiment: Experiment | undefined,
  draft: Readonly<Record<string, string>> | undefined,
) {
  return {
    title: draft?.["title"] ?? experiment?.title,
    owner: draft?.["owner"] ?? experiment?.owner,
    reviewDate: draft?.["reviewDate"] ?? experiment?.reviewDate ?? "",
    plan: mergePlanDraft(experiment?.plan, draft),
  };
}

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
  const draftKey = formDrafts.draftKey(experiment?.id);
  const baseline = draftBaseline(experiment);
  const [restoredDraft, setRestoredDraft] = useState<
    Readonly<Record<string, string>> | undefined
  >(() => formDrafts.read(draftKey));
  const [resetCount, setResetCount] = useState(0);

  function persistDraft(event: SyntheticEvent<HTMLFormElement>): void {
    formDrafts.write(
      draftKey,
      formDrafts.fromFormData(new FormData(event.currentTarget)),
      baseline,
    );
  }

  function discardDraft(): void {
    formDrafts.clear(draftKey);
    setRestoredDraft(undefined);
    setResetCount((count) => count + 1);
  }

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
          kind: "create",
          body: { ...fields, ...(reviewDate === "" ? {} : { reviewDate }) },
        },
        {
          onSuccess: (record) => {
            formDrafts.clear(draftKey);
            void navigate({
              href: experimentPath(experimentRef(record)),
              replace: true,
            });
          },
        },
      );
    } else {
      mutation.mutate(
        {
          kind: "edit",
          id: experiment.id,
          body: {
            ...fields,
            expectedRevision: experiment.revision,
            reviewDate: reviewDate || null,
          },
        },
        {
          onSuccess: () => {
            formDrafts.clear(draftKey);
            onSaved?.();
          },
        },
      );
    }
  }

  const defaults = draftDefaults(experiment, restoredDraft);

  return (
    <form
      key={resetCount}
      className="experiments-form"
      onInput={persistDraft}
      onChange={persistDraft}
      onSubmit={save}
      aria-label="Experiment draft"
    >
      {restoredDraft !== undefined && (
        <formDrafts.Banner onDiscard={discardDraft} />
      )}
      <FormError error={mutation.error} />
      <TextInput
        label="Title"
        name="title"
        required
        maxLength={200}
        defaultValue={defaults.title}
      />
      <TextInput
        label="Owner"
        name="owner"
        required
        maxLength={200}
        defaultValue={defaults.owner}
      />
      <TextInput
        label="Review date"
        name="reviewDate"
        type="date"
        hint="The review queue uses Pacific Time."
        defaultValue={defaults.reviewDate}
      />
      <PlanFields
        {...(defaults.plan === undefined ? {} : { plan: defaults.plan })}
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
  const listQuery = useQuery(
    experimentListQuery(useExperimentsApi(api), "all", ""),
  );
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
