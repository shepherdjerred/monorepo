import { Button, FormActions, Section } from "@shepherdjerred/console-ui";
import {
  useEffect,
  useRef,
  useState,
  type SubmitEvent,
  type SyntheticEvent,
} from "react";

import type { Experiment } from "@shepherdjerred/experiments/contract";
import {
  EvidenceFields,
  HandoffFields,
  LinkFields,
  ReviewFields,
  readFlagChange,
  readLink,
} from "./action-fields.tsx";
import { useExperimentMutation } from "./api.ts";
import { DraftForm } from "./draft-page.tsx";
import { PlanFields, TextArea, fieldText, readPlan } from "./fields.tsx";
import { formDrafts } from "./form-drafts.tsx";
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
  handoff: {
    title: "Hand off owner",
    submit: "Transfer ownership",
    success: "Ownership handed off.",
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
  draft,
  onDraftFieldChange,
}: {
  readonly action: Exclude<DetailAction, "edit">;
  readonly experiment: Experiment;
  readonly draft?: Readonly<Record<string, string>> | undefined;
  readonly onDraftFieldChange?:
    | ((name: string, value: string | undefined) => void)
    | undefined;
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
      return (
        <LinkFields draft={draft} onDraftFieldChange={onDraftFieldChange} />
      );
    case "evidence":
      return (
        <EvidenceFields draft={draft} onDraftFieldChange={onDraftFieldChange} />
      );
    case "handoff":
      return <HandoffFields experiment={experiment} />;
    case "review":
      return (
        <ReviewFields
          experiment={experiment}
          draft={draft}
          onDraftFieldChange={onDraftFieldChange}
        />
      );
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
    case "handoff": {
      const note = fieldText(form, "note");
      return {
        toOwner: fieldText(form, "toOwner"),
        ...(note === "" ? {} : { note }),
      };
    }
    case "review": {
      const outcome = fieldText(form, "outcome");
      const waiveEvidenceReason = fieldText(form, "waiveEvidenceReason");
      return {
        outcome,
        rationale: fieldText(form, "rationale"),
        ...(outcome === "extend"
          ? { reviewDate: fieldText(form, "reviewDate") }
          : {}),
        ...(waiveEvidenceReason === "" ? {} : { waiveEvidenceReason }),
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
  const draftKey =
    action === "evidence" || action === "review"
      ? formDrafts.actionKey(experiment.id, action)
      : undefined;
  const [liveDraft, setLiveDraft] = useState<
    Readonly<Record<string, string>> | undefined
  >(() => (draftKey === undefined ? undefined : formDrafts.read(draftKey)));
  const [showRestoredBanner, setShowRestoredBanner] = useState(
    () => liveDraft !== undefined,
  );
  const [resetCount, setResetCount] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const liveDraftRef = useRef(liveDraft);

  function persistForm(
    form: HTMLFormElement,
    override?: { readonly name: string; readonly value: string | undefined },
  ): void {
    const values = formDrafts.merge(
      liveDraftRef.current,
      formDrafts.fromFormData(new FormData(form)),
      override,
    );
    liveDraftRef.current = values;
    setLiveDraft(values);
    if (draftKey !== undefined) {
      formDrafts.write(draftKey, values);
    }
  }

  function handleDraftInput(event: SyntheticEvent<HTMLFormElement>): void {
    persistForm(event.currentTarget);
  }

  function handleDraftFieldChange(
    name: string,
    value: string | undefined,
  ): void {
    if (formRef.current !== null) {
      persistForm(formRef.current, { name, value });
    }
  }

  function discardDraft(): void {
    if (draftKey !== undefined) {
      formDrafts.clear(draftKey);
    }
    liveDraftRef.current = undefined;
    setLiveDraft(undefined);
    setShowRestoredBanner(false);
    setResetCount((count) => count + 1);
  }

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
      {
        onSuccess: () => {
          if (draftKey !== undefined) {
            formDrafts.clear(draftKey);
          }
          liveDraftRef.current = undefined;
          setLiveDraft(undefined);
          setShowRestoredBanner(false);
          onSaved();
        },
      },
    );
  }

  return (
    <form
      key={resetCount}
      ref={formRef}
      onInput={handleDraftInput}
      onChange={handleDraftInput}
      onSubmit={save}
      className="experiments-form"
      aria-labelledby="experiment-action"
    >
      {showRestoredBanner && <formDrafts.Banner onDiscard={discardDraft} />}
      <FormError error={mutation.error} />
      <ActionFields
        action={action}
        experiment={experiment}
        draft={liveDraft}
        onDraftFieldChange={handleDraftFieldChange}
      />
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
