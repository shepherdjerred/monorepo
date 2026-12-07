import {
  VoiceNoteStatus,
  type Task,
  type VoiceNote,
} from "@shepherdjerred/facet-protocol";
import { useEffect, useId, useState } from "react";
import type { VoiceNotePatch } from "#sync/voice-notes-api.ts";
import { Icon } from "#ui/icons.tsx";
import {
  formatVoiceNoteDuration,
  formatVoiceNoteRecordedAt,
  isSuggestedTaskUnreviewed,
  isVoiceNoteInFlight,
  unreviewedSuggestedTasks,
  voiceNoteDisplayTitle,
  voiceNoteStatusLabel,
} from "./voice-notes-model.ts";
import {
  actionErrorMessage,
  VoiceNoteAudioSection,
  VoiceNoteSuggestedTaskItem,
  VoiceNoteTranscriptSection,
} from "./voice-notes-sections.tsx";

function VoiceNoteTitleField(props: {
  note: VoiceNote;
  editable: boolean;
  saving: boolean;
  onSaveTitle: (title: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(props.note.title);
  const inputId = useId();

  useEffect(() => {
    setDraft(props.note.title);
  }, [props.note.id, props.note.title]);

  async function commit(): Promise<void> {
    if (!props.editable || props.saving) return;
    const trimmed = draft.trim();
    if (trimmed === props.note.title.trim()) {
      setDraft(props.note.title);
      return;
    }
    await props.onSaveTitle(trimmed);
  }

  return (
    <div className="voice-note-title-wrap">
      <label className="visually-hidden" htmlFor={inputId}>
        Voice note title
      </label>
      <input
        id={inputId}
        type="text"
        className="title-field voice-note-title-input"
        value={draft}
        placeholder={voiceNoteDisplayTitle(props.note)}
        disabled={!props.editable || props.saving}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onBlur={() => {
          void commit();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            setDraft(props.note.title);
            event.currentTarget.blur();
          }
        }}
      />
    </div>
  );
}

function VoiceNoteDetailActions(props: {
  note: VoiceNote;
  busyAction: string | null;
  confirmDelete: boolean;
  onReprocess: () => void;
  onToggleArchive: () => void;
  onAskDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
}) {
  const { note, busyAction } = props;
  return (
    <div className="voice-note-detail-actions">
      {note.status === VoiceNoteStatus.Failed ? (
        <button
          type="button"
          className="primary"
          disabled={busyAction !== null}
          onClick={props.onReprocess}
        >
          {busyAction === "reprocess" ? "Retrying…" : "Retry"}
        </button>
      ) : null}
      <button
        type="button"
        className="secondary"
        disabled={busyAction !== null}
        onClick={props.onToggleArchive}
      >
        {note.is_archived ? "Unarchive" : "Archive"}
      </button>
      {props.confirmDelete ? (
        <div className="voice-note-delete-confirm">
          <span>Delete this voice note?</span>
          <button
            type="button"
            className="danger"
            disabled={busyAction !== null}
            onClick={props.onConfirmDelete}
          >
            {busyAction === "delete" ? "Deleting…" : "Confirm delete"}
          </button>
          <button
            type="button"
            className="text-button"
            disabled={busyAction !== null}
            onClick={props.onCancelDelete}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="danger"
          disabled={busyAction !== null}
          onClick={props.onAskDelete}
        >
          Delete
        </button>
      )}
    </div>
  );
}

function VoiceNoteSummarySection(props: { note: VoiceNote }) {
  const { note } = props;
  return (
    <section className="feature-card voice-note-section" aria-label="Summary">
      <h2>Summary</h2>
      {note.summary.trim() === "" ? (
        <p className="feature-note">
          {isVoiceNoteInFlight(note)
            ? "Generating summary…"
            : "No summary yet."}
        </p>
      ) : (
        <p className="voice-note-summary-text">{note.summary}</p>
      )}
      {note.tags.length === 0 ? null : (
        <div className="feature-chips" aria-label="Tags">
          {note.tags.map((tag) => (
            <span key={tag} className="feature-chip">
              #{tag}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

function VoiceNoteStatusBanners(props: {
  note: VoiceNote;
  error: string | null;
}) {
  const { note, error } = props;
  const failureMessage =
    note.error_message === undefined || note.error_message === ""
      ? "Processing failed for this voice note."
      : note.error_message;
  return (
    <>
      {error === null ? null : (
        <p className="alert workspace-alert" role="alert">
          {error}
        </p>
      )}
      {isVoiceNoteInFlight(note) ? (
        <p className="voice-note-banner" role="status">
          Transcribing audio and extracting suggested tasks… This view updates
          automatically.
        </p>
      ) : null}
      {note.status === VoiceNoteStatus.Failed ? (
        <div className="alert workspace-alert" role="alert">
          {failureMessage}
        </div>
      ) : null}
    </>
  );
}

export type VoiceNoteDetailCallbacks = {
  onOpenTaskById: (taskId: string) => void;
  onLoadAudio: (id: string, signal: AbortSignal) => Promise<Blob>;
  onPromoteSuggestedTask: (
    voiceNoteId: string,
    suggestedId: string,
  ) => Promise<{ task: Task; voice_note: VoiceNote }>;
  onDismissSuggestedTask: (
    voiceNoteId: string,
    suggestedId: string,
  ) => Promise<VoiceNote>;
  onReprocess: (id: string) => Promise<VoiceNote>;
  onUpdate: (id: string, patch: VoiceNotePatch) => Promise<VoiceNote>;
  onDelete: (id: string) => Promise<void>;
};

export type VoiceNoteDetailProps = VoiceNoteDetailCallbacks & {
  note: VoiceNote;
  profileKey: string;
  isConnected: boolean;
  canWrite: boolean;
  taskHrefById?: ((taskId: string) => string) | undefined;
  onBackToList: () => void;
};

export function VoiceNoteDetailPane(props: VoiceNoteDetailProps) {
  const { note, isConnected, canWrite } = props;
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setConfirmDelete(false);
    setError(null);
    setBusyAction(null);
  }, [note.id]);

  const editable = canWrite && isConnected;
  const titleEditable = editable && !isVoiceNoteInFlight(note);
  const unreviewedCount = unreviewedSuggestedTasks(note).length;
  const orderedSuggestions = [...note.suggested_tasks].sort((left, right) => {
    const leftRank = isSuggestedTaskUnreviewed(left) ? 0 : 1;
    const rightRank = isSuggestedTaskUnreviewed(right) ? 0 : 1;
    return leftRank - rightRank;
  });

  async function runAction(
    key: string,
    fallback: string,
    action: () => Promise<unknown>,
  ): Promise<void> {
    setBusyAction(key);
    setError(null);
    try {
      await action();
    } catch (actionError) {
      setError(actionErrorMessage(actionError, fallback));
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <article
      className="voice-note-detail"
      aria-label={voiceNoteDisplayTitle(note)}
    >
      <button
        type="button"
        className="text-button voice-note-mobile-back"
        onClick={props.onBackToList}
      >
        <Icon name="chevron-left" />
        Voice Notes
      </button>

      <header className="voice-note-detail-header">
        <VoiceNoteTitleField
          note={note}
          editable={titleEditable}
          saving={busyAction === "title"}
          onSaveTitle={(title) =>
            runAction("title", "Could not update the title.", () =>
              props.onUpdate(note.id, { title }),
            )
          }
        />
        <div className="voice-note-detail-meta">
          <time dateTime={note.recorded_at}>
            {formatVoiceNoteRecordedAt(note.recorded_at)}
          </time>
          <span aria-hidden="true">·</span>
          <span>{formatVoiceNoteDuration(note.duration_seconds)}</span>
          {note.source_device.trim() === "" ? null : (
            <>
              <span aria-hidden="true">·</span>
              <span>{note.source_device}</span>
            </>
          )}
          <span className="voice-note-pill" data-status={note.status}>
            {voiceNoteStatusLabel(note.status)}
          </span>
          {note.is_archived ? (
            <span className="voice-note-pill" data-tone="muted">
              Archived
            </span>
          ) : null}
        </div>
        {editable ? (
          <VoiceNoteDetailActions
            note={note}
            busyAction={busyAction}
            confirmDelete={confirmDelete}
            onReprocess={() => {
              void runAction(
                "reprocess",
                "Could not retry processing this voice note.",
                () => props.onReprocess(note.id),
              );
            }}
            onToggleArchive={() => {
              void runAction(
                "archive",
                "Could not update archive status.",
                () =>
                  props.onUpdate(note.id, { is_archived: !note.is_archived }),
              );
            }}
            onAskDelete={() => {
              setConfirmDelete(true);
            }}
            onConfirmDelete={() => {
              void runAction(
                "delete",
                "Could not delete this voice note.",
                async () => {
                  await props.onDelete(note.id);
                  setConfirmDelete(false);
                },
              );
            }}
            onCancelDelete={() => {
              setConfirmDelete(false);
            }}
          />
        ) : null}
      </header>

      <VoiceNoteStatusBanners note={note} error={error} />

      <VoiceNoteAudioSection
        note={note}
        profileKey={props.profileKey}
        isConnected={isConnected}
        onLoadAudio={props.onLoadAudio}
      />

      <VoiceNoteSummarySection note={note} />

      <section
        className="feature-card voice-note-section"
        aria-label="Suggested tasks"
      >
        <div className="voice-note-section-header">
          <h2>Suggested Tasks</h2>
          {unreviewedCount > 0 ? (
            <span className="voice-note-pill" data-tone="accent">
              {unreviewedCount} to review
            </span>
          ) : null}
        </div>
        {orderedSuggestions.length === 0 ? (
          <p className="feature-note">
            {isVoiceNoteInFlight(note)
              ? "Extracting tasks…"
              : "No suggested tasks for this voice note."}
          </p>
        ) : (
          <ul className="voice-note-suggestions">
            {orderedSuggestions.map((suggested) => {
              const createdId = suggested.created_task_id ?? "";
              return (
                <VoiceNoteSuggestedTaskItem
                  key={suggested.id}
                  suggested={suggested}
                  editable={editable}
                  busy={busyAction === `suggestion:${suggested.id}`}
                  taskHref={
                    createdId === ""
                      ? undefined
                      : props.taskHrefById?.(createdId)
                  }
                  onPromote={() => {
                    void runAction(
                      `suggestion:${suggested.id}`,
                      "Could not add this task to Facet.",
                      () => props.onPromoteSuggestedTask(note.id, suggested.id),
                    );
                  }}
                  onDismiss={() => {
                    void runAction(
                      `suggestion:${suggested.id}`,
                      "Could not dismiss this suggested task.",
                      () => props.onDismissSuggestedTask(note.id, suggested.id),
                    );
                  }}
                  onOpenTask={props.onOpenTaskById}
                />
              );
            })}
          </ul>
        )}
      </section>

      <VoiceNoteTranscriptSection note={note} />
    </article>
  );
}
