import { useId, useRef, useState, type SubmitEvent } from "react";
import { BotIcon, LockIcon, SendIcon } from "lucide-react";
import { Button, Field, State } from "@shepherdjerred/console-ui";
import {
  ProductQuestionSchema,
  type CaseDetail,
} from "@shepherdjerred/ops-model/support/contract.ts";
import type { CaseActions } from "./case-actions.ts";

function CodeDraftDialog({
  actions,
  revision,
  onDraft,
}: {
  readonly actions: CaseActions;
  readonly revision: number;
  readonly onDraft: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const [question, setQuestion] = useState("");
  const [open, setOpen] = useState(false);
  const parsed = ProductQuestionSchema.safeParse(question);

  function generate(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!parsed.success) return;
    actions.run(
      { action: "draftFromCode", question: parsed.data },
      revision,
      () => {
        setQuestion("");
        dialog.current?.close();
        onDraft();
      },
    );
  }

  return (
    <>
      <Button
        type="button"
        variant="default"
        disabled={actions.busy}
        onClick={() => {
          actions.clearError();
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        <BotIcon aria-hidden="true" />
        Draft from code
      </Button>
      <dialog
        ref={dialog}
        className="ui-dialog"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onClose={() => {
          setOpen(false);
        }}
      >
        <form onSubmit={generate}>
          <div className="ui-dialog-head">
            <h2 id={titleId} className="ui-dialog-title">
              Draft from code
            </h2>
          </div>
          <div className="ui-dialog-body">
            <p id={descriptionId} className="ui-dialog-description">
              Ask a general product question. Leave out customer names, links,
              messages, and attachments.
            </p>
            <Field label="Product question">
              {(control) => (
                <textarea
                  {...control}
                  value={question}
                  maxLength={400}
                  minLength={12}
                  rows={4}
                  required
                  onChange={(event) => {
                    setQuestion(event.target.value);
                    actions.clearError();
                  }}
                />
              )}
            </Field>
            {open && actions.error !== undefined && (
              <State kind="error">{actions.error}</State>
            )}
            {question.trim().length >= 12 && !parsed.success && (
              <p role="status">{parsed.error.issues[0]?.message}</p>
            )}
          </div>
          <div className="ui-dialog-actions">
            <Button type="button" onClick={() => dialog.current?.close()}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={!parsed.success || actions.busy}
            >
              {actions.busy ? "Generating draft…" : "Generate draft"}
            </Button>
          </div>
        </form>
      </dialog>
    </>
  );
}

export function ComposerActions({
  actions,
  record,
  isNote,
  reply,
  replyForm,
  submitLabel,
  readyToSubmit,
  notice,
  onDraft,
}: {
  readonly actions: CaseActions;
  readonly record: Pick<CaseDetail, "draft" | "revision">;
  readonly isNote: boolean;
  readonly reply: string;
  readonly replyForm: string;
  readonly submitLabel: string;
  readonly readyToSubmit: boolean;
  readonly notice: string;
  readonly onDraft: () => void;
}) {
  const showDraftPrompt = !isNote && record.draft === null;
  const SubmitIcon = isNote ? LockIcon : SendIcon;
  return (
    <div className="support-actions">
      <span className="support-copy-muted" role="status">
        {notice}
      </span>
      {notice === "" && showDraftPrompt && (
        <span className="support-draft-hint">
          Agents can propose replies with <code>toolkit support draft</code>.
        </span>
      )}
      {actions.canDraftFromCode && showDraftPrompt && reply.trim() === "" && (
        <CodeDraftDialog
          actions={actions}
          revision={record.revision}
          onDraft={onDraft}
        />
      )}
      <Button
        type="submit"
        form={replyForm}
        variant="primary"
        disabled={actions.busy || !readyToSubmit}
      >
        <SubmitIcon aria-hidden="true" />
        {isNote ? "Save note" : submitLabel}
      </Button>
    </div>
  );
}
