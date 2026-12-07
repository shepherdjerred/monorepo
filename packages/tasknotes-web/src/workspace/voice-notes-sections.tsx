import type {
  VoiceNote,
  VoiceNoteSuggestedTask,
} from "@shepherdjerred/facet-protocol";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Icon } from "#ui/icons.tsx";
import { WorkspaceLink } from "#ui/sidebar.tsx";
import {
  formatVoiceNoteDuration,
  isVoiceNoteInFlight,
} from "./voice-notes-model.ts";

export function actionErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== ""
    ? error.message
    : fallback;
}

function AudioBlobPlayer(props: { blob: Blob }) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(props.blob);
    setObjectUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [props.blob]);

  if (objectUrl === null) {
    return (
      <p className="feature-note" aria-busy="true">
        Preparing audio…
      </p>
    );
  }

  return (
    <audio
      className="voice-note-audio"
      controls
      preload="metadata"
      src={objectUrl}
      aria-label="Voice note recording"
    />
  );
}

export function VoiceNoteAudioSection(props: {
  note: VoiceNote;
  profileKey: string;
  isConnected: boolean;
  onLoadAudio: (id: string, signal: AbortSignal) => Promise<Blob>;
}) {
  const { note, profileKey, isConnected, onLoadAudio } = props;
  const query = useQuery({
    queryKey: ["tasknotes", "voice-note-audio", profileKey, note.id],
    queryFn: ({ signal }) => onLoadAudio(note.id, signal),
    enabled: isConnected,
    retry: false,
    staleTime: 5 * 60_000,
  });

  return (
    <section className="feature-card voice-note-section" aria-label="Audio">
      <div className="voice-note-section-header">
        <h2>Recording</h2>
        <span className="feature-note">
          {formatVoiceNoteDuration(note.duration_seconds)}
        </span>
      </div>
      {isConnected ? (
        <LoadingBlock
          values={{ audio: Loaded.fromQuery(query) }}
          delayMs={0}
          minDurationMs={0}
          fallback={
            <p className="feature-note" role="status" aria-busy="true">
              Loading audio…
            </p>
          }
          renderError={(errors) => (
            <div className="voice-note-audio-error" role="alert">
              <p className="alert">
                {actionErrorMessage(
                  errors[0].error,
                  "Could not load voice note audio.",
                )}
              </p>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  void query.refetch();
                }}
              >
                Retry audio
              </button>
            </div>
          )}
        >
          {({ audio }) => <AudioBlobPlayer blob={audio} />}
        </LoadingBlock>
      ) : (
        <p className="feature-note">
          Connect to a Facet server to play voice note audio.
        </p>
      )}
    </section>
  );
}

function SuggestedTaskMeta(props: { suggested: VoiceNoteSuggestedTask }) {
  const projectName = props.suggested.suggested_project_name ?? "";
  const dueDate = props.suggested.suggested_due_date ?? "";
  if (projectName === "" && dueDate === "") return null;
  return (
    <div className="feature-chips voice-note-suggestion-meta">
      {projectName === "" ? null : (
        <span className="feature-chip">{projectName}</span>
      )}
      {dueDate === "" ? null : (
        <span className="feature-chip">Due {dueDate}</span>
      )}
    </div>
  );
}

function SuggestedTaskActions(props: {
  createdTaskId: string | null;
  dismissed: boolean;
  editable: boolean;
  busy: boolean;
  taskHref?: string | undefined;
  onPromote: () => void;
  onDismiss: () => void;
  onOpenTask: (taskId: string) => void;
}) {
  if (props.createdTaskId !== null) {
    const taskId = props.createdTaskId;
    return (
      <WorkspaceLink
        className="text-button voice-note-added-link"
        href={props.taskHref}
        onActivate={() => {
          props.onOpenTask(taskId);
        }}
      >
        <Icon name="check" />
        Added
      </WorkspaceLink>
    );
  }
  if (props.dismissed) {
    return (
      <span className="voice-note-pill" data-tone="muted">
        Dismissed
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        className="primary voice-note-promote-button"
        disabled={!props.editable || props.busy}
        onClick={props.onPromote}
      >
        {props.busy ? "Adding…" : "Add to Facet"}
      </button>
      <button
        type="button"
        className="secondary"
        disabled={!props.editable || props.busy}
        onClick={props.onDismiss}
      >
        Dismiss
      </button>
    </>
  );
}

export function VoiceNoteSuggestedTaskItem(props: {
  suggested: VoiceNoteSuggestedTask;
  editable: boolean;
  busy: boolean;
  taskHref?: string | undefined;
  onPromote: () => void;
  onDismiss: () => void;
  onOpenTask: (taskId: string) => void;
}) {
  const { suggested } = props;
  const createdTaskId =
    suggested.created_task_id === undefined || suggested.created_task_id === ""
      ? null
      : suggested.created_task_id;
  const state =
    createdTaskId === null
      ? suggested.dismissed
        ? "dismissed"
        : "pending"
      : "promoted";

  return (
    <li className="voice-note-suggestion" data-state={state}>
      <div className="voice-note-suggestion-body">
        <div className="voice-note-suggestion-heading">
          <span className="voice-note-suggestion-title">{suggested.title}</span>
          {suggested.suggested_priority === undefined ? null : (
            <span
              className="priority-pill"
              data-priority={suggested.suggested_priority}
            >
              {suggested.suggested_priority}
            </span>
          )}
        </div>
        {suggested.description.trim() === "" ? null : (
          <p className="feature-note">{suggested.description}</p>
        )}
        <SuggestedTaskMeta suggested={suggested} />
      </div>
      <div className="voice-note-suggestion-actions">
        <SuggestedTaskActions
          createdTaskId={createdTaskId}
          dismissed={suggested.dismissed}
          editable={props.editable}
          busy={props.busy}
          taskHref={props.taskHref}
          onPromote={props.onPromote}
          onDismiss={props.onDismiss}
          onOpenTask={props.onOpenTask}
        />
      </div>
    </li>
  );
}

export function VoiceNoteTranscriptSection(props: { note: VoiceNote }) {
  const [mode, setMode] = useState<"cleaned" | "raw">("cleaned");
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(
    null,
  );

  useEffect(() => {
    setMode("cleaned");
    setCopied(false);
    return () => {
      if (timerRef.current !== null) globalThis.clearTimeout(timerRef.current);
    };
  }, [props.note.id]);

  const activeText =
    mode === "cleaned" ? props.note.transcript : props.note.raw_transcript;

  async function copyTranscript(): Promise<void> {
    if (activeText.trim() === "") return;
    try {
      await navigator.clipboard.writeText(activeText);
      setCopied(true);
      if (timerRef.current !== null) globalThis.clearTimeout(timerRef.current);
      timerRef.current = globalThis.setTimeout(() => {
        setCopied(false);
      }, 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section
      className="feature-card voice-note-section"
      aria-label="Transcript"
    >
      <div className="voice-note-section-header">
        <h2>Transcript</h2>
        <div className="voice-note-transcript-controls">
          <div
            className="voice-note-segmented"
            role="group"
            aria-label="Transcript version"
          >
            <button
              type="button"
              aria-pressed={mode === "cleaned"}
              onClick={() => {
                setMode("cleaned");
              }}
            >
              Cleaned
            </button>
            <button
              type="button"
              aria-pressed={mode === "raw"}
              onClick={() => {
                setMode("raw");
              }}
            >
              Raw
            </button>
          </div>
          <button
            type="button"
            className="secondary"
            disabled={activeText.trim() === ""}
            onClick={() => {
              void copyTranscript();
            }}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
      {activeText.trim() === "" ? (
        <p className="feature-note">
          {isVoiceNoteInFlight(props.note)
            ? "Transcript will appear once processing finishes."
            : "No transcript available for this version."}
        </p>
      ) : (
        <p className="voice-note-transcript-text">{activeText}</p>
      )}
    </section>
  );
}
