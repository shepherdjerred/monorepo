import {
  useId,
  useRef,
  useState,
  type RefObject,
  type SubmitEvent,
} from "react";
import { BotIcon, LockIcon, SendIcon } from "lucide-react";
import { Button, Chip, Field, State, Tabs } from "@shepherdjerred/console-ui";
import {
  BodySchema,
  type CaseDetail,
} from "@shepherdjerred/ops-model/support/contract.ts";
import type { CaseActions } from "./case-actions.ts";

type ReplyReview = {
  readonly body: string;
  readonly revision: number;
  readonly destination: NonNullable<CaseDetail["destination"]>;
  readonly requester: string | null;
};

function ReplyReviewContents({
  review,
  record,
  actions,
  close,
  onSent,
}: {
  readonly review: ReplyReview;
  readonly record: CaseDetail;
  readonly actions: CaseActions;
  readonly close: () => void;
  readonly onSent: () => void;
}): React.JSX.Element {
  const stale = review.revision !== record.revision;
  return (
    <>
      <div className="ui-dialog-body">
        <dl className="support-review-target">
          {review.requester !== null && !review.destination.public && (
            <div>
              <dt>To</dt>
              <dd>{review.requester}</dd>
            </div>
          )}
          <div>
            <dt>Destination</dt>
            <dd>{review.destination.label}</dd>
          </div>
        </dl>
        {review.destination.public && (
          <p>This comment will be public on the original GitHub issue.</p>
        )}
        <p className="support-review-body">{review.body}</p>
        {stale ? (
          <State kind="error">
            The case changed since you opened this review. Return to the case to
            check the latest information.
          </State>
        ) : (
          actions.error !== undefined && (
            <State kind="error">{actions.error}</State>
          )
        )}
      </div>
      <div className="ui-dialog-actions">
        <Button type="button" onClick={close} disabled={actions.busy}>
          Keep editing
        </Button>
        <Button
          type="button"
          variant="primary"
          disabled={stale || actions.busy}
          onClick={() => {
            actions.run(
              { action: "approve", body: review.body },
              review.revision,
              onSent,
            );
          }}
        >
          {actions.busy
            ? "Queueing…"
            : review.destination.public
              ? "Approve public comment"
              : "Approve and queue"}
        </Button>
      </div>
    </>
  );
}

function DraftEvidence({
  draft,
  actions,
  onDiscard,
}: {
  readonly draft: NonNullable<CaseDetail["draft"]>;
  readonly actions: CaseActions;
  readonly onDiscard: () => void;
}): React.JSX.Element {
  const sources = new Map(
    draft.evidence.map((evidence) => [JSON.stringify(evidence), evidence]),
  );
  return (
    <div className="support-evidence">
      <div className="support-row support-row-wrap">
        <strong>
          <BotIcon aria-hidden="true" /> Suggested reply
        </strong>
        <Chip>{draft.author}</Chip>
        <Button type="button" disabled={actions.busy} onClick={onDiscard}>
          Discard draft
        </Button>
      </div>
      {draft.topic !== null && <p>{draft.topic}</p>}
      {draft.stale && (
        <p className="support-stale" role="status">
          A new message arrived after this draft. Review the conversation before
          using it.
        </p>
      )}
      {sources.size > 0 && (
        <details>
          <summary>Inspect sources ({sources.size})</summary>
          <ul className="support-evidence-list">
            {[...sources].map(([key, evidence]) => (
              <li key={key}>
                <code>{evidence.path}</code>
                <span> · {evidence.revision}</span>
                {evidence.summary !== undefined && <p>{evidence.summary}</p>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {draft.stale && (
        <details>
          <summary>View stale draft</summary>
          <p className="support-review-body">{draft.body}</p>
        </details>
      )}
    </div>
  );
}

function reviewLabel(destination: CaseDetail["destination"]): string {
  return destination?.public === true
    ? "Review public comment"
    : "Review reply";
}

function ReplyReviewDialog({
  dialog,
  review,
  record,
  actions,
  onClose,
  onSent,
}: {
  readonly dialog: RefObject<HTMLDialogElement | null>;
  readonly review: ReplyReview | undefined;
  readonly record: CaseDetail;
  readonly actions: CaseActions;
  readonly onClose: () => void;
  readonly onSent: () => void;
}): React.JSX.Element {
  const title = useId();
  function keepEditing(): void {
    dialog.current?.close();
  }
  return (
    <dialog
      ref={dialog}
      className="ui-dialog"
      aria-labelledby={title}
      onCancel={(event) => {
        if (actions.busy) event.preventDefault();
      }}
      onClose={onClose}
    >
      <div className="ui-dialog-head">
        <h1 className="ui-dialog-title" id={title}>
          {reviewLabel(review?.destination ?? null)}
        </h1>
      </div>
      {review === undefined ? null : (
        <ReplyReviewContents
          review={review}
          record={record}
          actions={actions}
          close={keepEditing}
          onSent={() => {
            keepEditing();
            onSent();
          }}
        />
      )}
    </dialog>
  );
}

const REPLY_MODES = [
  { value: "reply", label: "Reply" },
  { value: "note", label: "Private note" },
] as const;

type MessageMode = (typeof REPLY_MODES)[number]["value"];

function ComposerModes({
  canReply,
  mode,
  destination,
  onChange,
}: {
  readonly canReply: boolean;
  readonly mode: MessageMode;
  readonly destination: string | undefined;
  readonly onChange: (mode: MessageMode) => void;
}): React.JSX.Element {
  return (
    <div className="support-row support-row-wrap">
      {canReply ? (
        <Tabs
          label="Message type"
          options={REPLY_MODES}
          value={mode}
          onChange={onChange}
        />
      ) : (
        <Chip>
          <LockIcon aria-hidden="true" /> Private note
        </Chip>
      )}
      <span className="support-copy-muted">{destination}</span>
    </div>
  );
}

function ComposerStatus({
  notice,
  isNote,
  draft,
}: {
  readonly notice: string;
  readonly isNote: boolean;
  readonly draft: CaseDetail["draft"];
}): React.JSX.Element {
  return (
    <>
      <span className="support-copy-muted" role="status">
        {notice}
      </span>
      {notice === "" && !isNote && draft === null && (
        <span className="support-draft-hint">
          Agents can propose replies with <code>toolkit support draft</code>.
        </span>
      )}
    </>
  );
}

export function CaseComposer({
  record,
  actions,
}: {
  readonly record: CaseDetail;
  readonly actions: CaseActions;
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  const [review, setReview] = useState<ReplyReview>();
  const [mode, setMode] = useState<MessageMode>("reply");
  const [note, setNote] = useState("");
  const [replyOverride, setReply] = useState<string>();
  const [notice, setNotice] = useState("");

  const canReply = record.destination !== null && record.state !== "resolved";
  const isNote = !canReply || mode === "note";
  const draft = record.draft;
  const suggested = draft !== null && !draft.stale ? draft.body : "";
  const reply = replyOverride ?? suggested;
  const message = isNote
    ? { label: "Private note", value: note, change: setNote }
    : { label: "Reply text", value: reply, change: setReply };
  const valid = BodySchema.safeParse(message.value);

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!valid.success) return;
    if (isNote) {
      actions.run({ action: "note", body: valid.data }, record.revision, () => {
        setNote("");
        setNotice("Private note saved.");
      });
      return;
    }
    if (record.destination === null) return;
    actions.clearError();
    setReview({
      body: valid.data,
      revision: record.revision,
      destination: record.destination,
      requester: record.requester,
    });
    requestAnimationFrame(() => dialog.current?.showModal());
  }

  return (
    <footer className="support-composer">
      {draft !== null && (
        <DraftEvidence
          draft={draft}
          actions={actions}
          onDiscard={() => {
            actions.run({ action: "discardDraft" }, record.revision, () => {
              setReply(undefined);
              setNotice("Draft discarded.");
            });
          }}
        />
      )}
      <form className="support-form" onSubmit={submit}>
        <ComposerModes
          canReply={canReply}
          destination={
            isNote ? "Visible to operators" : record.destination?.label
          }
          mode={mode}
          onChange={(next) => {
            setMode(next);
            actions.clearError();
          }}
        />
        <Field label={message.label}>
          {(control) => (
            <textarea
              {...control}
              required
              maxLength={8000}
              rows={4}
              value={message.value}
              onChange={(event) => {
                message.change(event.target.value);
              }}
            />
          )}
        </Field>
        <div className="support-actions">
          <ComposerStatus notice={notice} isNote={isNote} draft={draft} />
          <Button
            type="submit"
            variant="primary"
            disabled={actions.busy || !valid.success}
          >
            {isNote ? (
              <LockIcon aria-hidden="true" />
            ) : (
              <SendIcon aria-hidden="true" />
            )}
            {isNote ? "Save note" : reviewLabel(record.destination)}
          </Button>
        </div>
        {review === undefined && actions.error !== undefined && (
          <State kind="error">{actions.error}</State>
        )}
      </form>
      <ReplyReviewDialog
        dialog={dialog}
        review={review}
        record={record}
        actions={actions}
        onClose={() => {
          setReview(undefined);
          actions.clearError();
        }}
        onSent={() => {
          setReply(undefined);
          setNotice("Reply approved and queued for delivery.");
        }}
      />
    </footer>
  );
}
