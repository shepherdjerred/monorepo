import { Button, FormActions, Section } from "@shepherdjerred/console-ui";
import { useEffect, useRef, type SubmitEvent } from "react";

import type { Experiment } from "@shepherdjerred/experiments/contract";
import {
  EvidenceFields,
  LinkFields,
  ReviewFields,
  readFlagChange,
  readLink,
} from "./action-fields.tsx";
import { useExperimentMutation } from "./api.ts";
import { DraftForm } from "./draft-page.tsx";
import { PlanFields, TextArea, fieldText, readPlan } from "./fields.tsx";
import { FormError } from "./presentation.tsx";

export const ACTIONS = {
  edit: {
    title: "Edit draft",
    submit: "Save changes",
    success: "Draft saved.",
  },
  start: {
    title: "Start experiment",
    submit: "Start experiment",
    success: "Experiment started.",
  },
  discard: {
    title: "Discard draft",
    submit: "Discard draft",
    success: "Draft discarded.",
  },
  amend: {
    title: "Amend plan",
    submit: "Save amendment",
    success: "Amendment saved.",
  },
  link: {
    title: "Add reference",
    submit: "Save reference",
    success: "Reference added.",
  },
  evidence: {
    title: "Add evidence",
    submit: "Save evidence",
    success: "Evidence added.",
  },
  review: {
    title: "Record decision",
    submit: "Save review",
    success: "Review recorded.",
  },
} as const;

export type DetailAction = keyof typeof ACTIONS;

function ActionFields({
  action,
  experiment,
}: {
  readonly action: Exclude<DetailAction, "edit">;
  readonly experiment: Experiment;
}) {
  switch (action) {
    case "start":
      return (
        <p>
          Start the saved draft and keep a copy of the current plan for review.
        </p>
      );
    case "discard":
      return (
        <>
          <p>
            Discard this draft experiment. It will remain in the audit history
            and can no longer be edited or started.
          </p>
          <TextArea
            label="Why are you discarding this draft? (optional)"
            name="reason"
          />
        </>
      );
    case "amend":
      return (
        <>
          <TextArea
            label="Why are you changing the plan?"
            name="rationale"
            required
          />
          <PlanFields plan={experiment.plan} />
        </>
      );
    case "link":
      return <LinkFields />;
    case "evidence":
      return <EvidenceFields />;
    case "review":
      return <ReviewFields experiment={experiment} />;
  }
}

function actionPayload(
  action: Exclude<DetailAction, "edit">,
  form: FormData,
): object {
  switch (action) {
    case "start":
      return {};
    case "discard": {
      const reason = fieldText(form, "reason");
      return reason === "" ? {} : { reason };
    }
    case "amend":
      return { rationale: fieldText(form, "rationale"), plan: readPlan(form) };
    case "link":
      return { link: readLink(form) };
    case "evidence": {
      const link = readLink(form);
      const flagChange = readFlagChange(form);
      return {
        note: fieldText(form, "note"),
        ...(link === undefined ? {} : { link }),
        ...(flagChange === undefined ? {} : { flagChange }),
      };
    }
    case "review": {
      const outcome = fieldText(form, "outcome");
      return {
        outcome,
        rationale: fieldText(form, "rationale"),
        ...(outcome === "extend"
          ? { reviewDate: fieldText(form, "reviewDate") }
          : {}),
      };
    }
  }
}

type ActionFormProps = {
  readonly api: string;
  readonly experiment: Experiment;
  readonly onSaved: () => void;
  readonly onCancel: () => void;
};

function ExperimentActionForm({
  api,
  experiment,
  onSaved,
  onCancel,
  action,
}: ActionFormProps & { readonly action: Exclude<DetailAction, "edit"> }) {
  const mutation = useExperimentMutation(api);

  function save(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    mutation.mutate(
      {
        kind: action,
        id: experiment.id,
        body: {
          expectedRevision: experiment.revision,
          ...actionPayload(action, form),
        },
      },
      { onSuccess: onSaved },
    );
  }

  return (
    <form
      onSubmit={save}
      className="experiments-form"
      aria-labelledby="experiment-action"
    >
      <FormError error={mutation.error} />
      <ActionFields action={action} experiment={experiment} />
      <FormActions
        submit={ACTIONS[action].submit}
        pending={mutation.isPending}
        {...(action === "discard" ? { pendingLabel: "Discarding…" } : {})}
        cancel={
          <Button
            type="button"
            onClick={onCancel}
            disabled={mutation.isPending}
          >
            Cancel
          </Button>
        }
      />
    </form>
  );
}

export function ActionCard({
  action,
  ...form
}: ActionFormProps & { readonly action: DetailAction }) {
  const title = ACTIONS[action].title;
  const headingText = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const heading = headingText.current?.closest("h2");
    if (heading !== undefined && heading !== null) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }, []);
  return (
    <Section
      title={
        <span id="experiment-action" ref={headingText}>
          {title}
        </span>
      }
    >
      <div className="ui-section-body">
        {action === "edit" ? (
          <DraftForm {...form} />
        ) : (
          <ExperimentActionForm action={action} {...form} />
        )}
      </div>
    </Section>
  );
}
