import type { VoiceNote } from "@shepherdjerred/facet-protocol";
import { useEffect, useId, useRef, useState } from "react";
import type { WorkspaceData } from "#sync/sync.ts";
import { Icon } from "#ui/icons.tsx";
import { WorkspaceLink } from "#ui/sidebar-parts.tsx";
import {
  VoiceNoteDetailPane,
  type VoiceNoteDetailCallbacks,
} from "./voice-notes-detail.tsx";
import {
  formatVoiceNoteDuration,
  formatVoiceNoteRecordedAt,
  hasInFlightVoiceNotes,
  isVoiceNoteInFlight,
  unreviewedSuggestedTasks,
  visibleVoiceNotes,
  voiceNoteDisplayTitle,
  voiceNoteStatusLabel,
} from "./voice-notes-model.ts";
import "#workspace/workspace-features.css";

const POLL_INTERVAL_MS = 3000;

export type VoiceNotesViewProps = VoiceNoteDetailCallbacks & {
  data: WorkspaceData;
  profileKey: string;
  isConnected: boolean;
  canWrite: boolean;
  selectedNoteId: string | null;
  noteHref?: ((noteId: string) => string) | undefined;
  taskHrefById?: ((taskId: string) => string) | undefined;
  onSelectNote: (noteId: string | null) => void;
  onUploadAudio: (file: File) => Promise<VoiceNote>;
  onPollSync: () => Promise<void>;
};

function VoiceNoteRow(props: {
  note: VoiceNote;
  selected: boolean;
  href?: string | undefined;
  onSelect: () => void;
}) {
  const { note, selected } = props;
  const suggestionCount = unreviewedSuggestedTasks(note).length;
  const inFlight = isVoiceNoteInFlight(note);

  return (
    <li>
      <WorkspaceLink
        className={`voice-note-row${selected ? " is-selected" : ""}`}
        current={selected}
        href={props.href}
        onActivate={props.onSelect}
      >
        <div className="voice-note-row-header">
          <span
            className={`voice-note-row-title${inFlight ? " is-processing" : ""}`}
          >
            {voiceNoteDisplayTitle(note)}
          </span>
          <span className="voice-note-pill" data-status={note.status}>
            {voiceNoteStatusLabel(note.status)}
          </span>
        </div>
        <div className="voice-note-row-meta">
          <time dateTime={note.recorded_at}>
            {formatVoiceNoteRecordedAt(note.recorded_at)}
          </time>
          <span aria-hidden="true">·</span>
          <span>{formatVoiceNoteDuration(note.duration_seconds)}</span>
          {note.is_archived ? (
            <span className="voice-note-pill" data-tone="muted">
              Archived
            </span>
          ) : null}
          {suggestionCount > 0 ? (
            <span className="voice-note-pill" data-tone="accent">
              {suggestionCount} {suggestionCount === 1 ? "task" : "tasks"}
            </span>
          ) : null}
        </div>
        {note.summary.trim() === "" ? null : (
          <p className="voice-note-row-summary">{note.summary}</p>
        )}
        {note.tags.length === 0 ? null : (
          <div className="voice-note-row-tags">
            {note.tags.slice(0, 4).map((tag) => (
              <span key={tag} className="voice-note-tag">
                #{tag}
              </span>
            ))}
          </div>
        )}
      </WorkspaceLink>
    </li>
  );
}

function VoiceNotesToolbar(props: {
  canUpload: boolean;
  uploading: boolean;
  archivedCount: number;
  includeArchived: boolean;
  onSelectFile: (file: File | undefined) => void;
  onToggleArchived: (checked: boolean) => void;
}) {
  const uploadInputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="voice-notes-toolbar">
      {props.canUpload ? (
        <>
          <input
            ref={uploadInputRef}
            type="file"
            className="visually-hidden"
            aria-label="Upload audio file"
            accept="audio/mp4,audio/m4a,audio/x-m4a,audio/mpeg,audio/wav,audio/x-wav,audio/webm,audio/ogg,.m4a,.mp3,.wav,.ogg,.webm"
            disabled={props.uploading}
            onChange={(event) => {
              props.onSelectFile(event.target.files?.[0]);
              if (uploadInputRef.current !== null) {
                uploadInputRef.current.value = "";
              }
            }}
          />
          <button
            type="button"
            className="secondary voice-notes-upload-button"
            disabled={props.uploading}
            onClick={() => {
              uploadInputRef.current?.click();
            }}
          >
            <Icon name="plus" />
            {props.uploading ? "Uploading…" : "Upload audio"}
          </button>
        </>
      ) : null}
      {props.archivedCount > 0 || props.includeArchived ? (
        <label className="feature-check voice-notes-archive-toggle">
          <input
            type="checkbox"
            checked={props.includeArchived}
            onChange={(event) => {
              props.onToggleArchived(event.target.checked);
            }}
          />
          <span>Archived ({props.archivedCount})</span>
        </label>
      ) : null}
    </div>
  );
}

export function VoiceNotesView(props: VoiceNotesViewProps) {
  const { data, isConnected, canWrite, selectedNoteId, onPollSync } = props;
  const [query, setQuery] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const searchId = useId();

  const shouldPoll = isConnected && hasInFlightVoiceNotes(data.voiceNotes);

  useEffect(() => {
    if (!shouldPoll) return;
    const timer = globalThis.setInterval(() => {
      void onPollSync();
    }, POLL_INTERVAL_MS);
    return () => {
      globalThis.clearInterval(timer);
    };
  }, [shouldPoll, onPollSync]);

  const archivedCount = data.voiceNotes.filter(
    (note) => !note.is_deleted && note.is_archived,
  ).length;
  const filteredNotes = visibleVoiceNotes(data.voiceNotes, {
    query,
    includeArchived,
  });

  const explicitNote =
    selectedNoteId === null
      ? null
      : (data.voiceNotes.find(
          (note) => note.id === selectedNoteId && !note.is_deleted,
        ) ?? null);
  const activeNote = explicitNote ?? filteredNotes[0] ?? null;

  async function handleFileSelected(file: File | undefined): Promise<void> {
    if (file === undefined) return;
    setUploading(true);
    setUploadError(null);
    setNotice(null);
    try {
      const created = await props.onUploadAudio(file);
      props.onSelectNote(created.id);
    } catch (error) {
      setUploadError(
        error instanceof Error && error.message !== ""
          ? error.message
          : "Could not upload voice note.",
      );
    } finally {
      setUploading(false);
    }
  }

  return (
    <div
      className="voice-notes"
      data-mobile-detail={explicitNote === null ? "false" : "true"}
    >
      <section className="voice-notes-list-pane" aria-label="Voice notes list">
        <div className="voice-notes-controls">
          <div className="search voice-notes-search">
            <label className="visually-hidden" htmlFor={searchId}>
              Search voice notes
            </label>
            <Icon name="search" />
            <input
              id={searchId}
              type="search"
              placeholder="Search voice notes"
              autoComplete="off"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
            />
          </div>
          <VoiceNotesToolbar
            canUpload={canWrite && isConnected}
            uploading={uploading}
            archivedCount={archivedCount}
            includeArchived={includeArchived}
            onSelectFile={(file) => {
              void handleFileSelected(file);
            }}
            onToggleArchived={setIncludeArchived}
          />
        </div>

        {uploadError === null ? null : (
          <p className="alert workspace-alert" role="alert">
            {uploadError}
          </p>
        )}

        {notice === null ? null : (
          <p className="voice-note-banner" role="status">
            {notice}
          </p>
        )}

        {filteredNotes.length === 0 ? (
          <div className="empty voice-notes-empty">
            <span className="empty-icon">
              <Icon name="waveform" />
            </span>
            <p>
              {query.trim() === ""
                ? "No voice notes yet."
                : "No voice notes match your search."}
            </p>
            {isConnected ? null : (
              <p className="feature-note">
                Connect to a Facet server to sync and upload voice notes.
              </p>
            )}
          </div>
        ) : (
          <ul className="voice-note-list">
            {filteredNotes.map((note) => (
              <VoiceNoteRow
                key={note.id}
                note={note}
                selected={activeNote?.id === note.id}
                href={props.noteHref?.(note.id)}
                onSelect={() => {
                  setNotice(null);
                  props.onSelectNote(note.id);
                }}
              />
            ))}
          </ul>
        )}
      </section>

      <section
        className="voice-notes-detail-pane"
        aria-label="Voice note details"
      >
        {activeNote === null ? (
          <div className="empty voice-notes-empty">
            <span className="empty-icon">
              <Icon name="waveform" />
            </span>
            <p>Select a voice note to listen and review suggested tasks.</p>
          </div>
        ) : (
          <VoiceNoteDetailPane
            key={activeNote.id}
            note={activeNote}
            profileKey={props.profileKey}
            isConnected={isConnected}
            canWrite={canWrite}
            taskHrefById={props.taskHrefById}
            onBackToList={() => {
              props.onSelectNote(null);
            }}
            onOpenTaskById={props.onOpenTaskById}
            onLoadAudio={props.onLoadAudio}
            onPromoteSuggestedTask={props.onPromoteSuggestedTask}
            onDismissSuggestedTask={props.onDismissSuggestedTask}
            onReprocess={props.onReprocess}
            onUpdate={props.onUpdate}
            onDelete={async (id) => {
              await props.onDelete(id);
              setNotice("Voice note deleted.");
              props.onSelectNote(null);
            }}
          />
        )}
      </section>
    </div>
  );
}
