import { useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Popover } from "@base-ui/react/popover";
import { Link } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { StickyNote, VolumeX } from "lucide-react";
import type {
  NoteColor,
  UserNoteDto,
} from "@shepherdjerred/orange/shared/types.ts";
import { useKnownUser } from "@shepherdjerred/orange/client/lib/known-users.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

const COLOR_OPTIONS: readonly {
  readonly value: NoteColor;
  readonly label: string;
}[] = [
  { value: "NONE", label: "None" },
  { value: "AMBER", label: "Amber" },
  { value: "GREEN", label: "Green" },
  { value: "BLUE", label: "Blue" },
  { value: "RED", label: "Red" },
  { value: "GRAY", label: "Gray" },
];

function isCompactViewport(): boolean {
  if (typeof globalThis.matchMedia !== "function") {
    return false;
  }
  return globalThis.matchMedia("(max-width: 640px)").matches;
}

function getChipLabel(note: UserNoteDto | null): string | null {
  if (note === null) return null;
  if (note.tag !== null && note.tag.length > 0) return note.tag;
  if (note.note.length > 0) return note.note;
  return note.muted ? "muted" : null;
}

function getNoteTriggerProps(username: string, note: UserNoteDto | null) {
  const chipLabel = getChipLabel(note);
  if (chipLabel === null || note === null) {
    return {
      chipLabel: null,
      className: "hn-note-add-btn",
      dataColor: undefined,
      title: `Add note for ${username}`,
      ariaLabel: `Add note for ${username}`,
    };
  }

  return {
    chipLabel,
    className: "hn-note-chip",
    dataColor: note.color,
    title: note.note.length > 0 ? note.note : `Edit note for ${username}`,
    ariaLabel: `${chipLabel} — edit note for ${username}`,
  };
}

function NoteTriggerContent(props: {
  readonly note: UserNoteDto | null;
  readonly chipLabel: string | null;
}) {
  if (props.chipLabel === null || props.note === null) {
    return <StickyNote size={11} aria-hidden="true" />;
  }

  return (
    <>
      {props.note.muted && <VolumeX size={11} aria-hidden="true" />}
      <span>{props.chipLabel}</span>
    </>
  );
}

function NoteEditorForm(props: {
  readonly username: string;
  readonly existing: UserNoteDto | null;
  readonly onDone: () => void;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [tag, setTag] = useState(props.existing?.tag ?? "");
  const [note, setNote] = useState(props.existing?.note ?? "");
  const [color, setColor] = useState<NoteColor>(
    props.existing?.color ?? "NONE",
  );
  const [muted, setMuted] = useState(props.existing?.muted ?? false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: trpc.notes.list.pathKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.feeds.pathKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.items.pathKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.users.pathKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.search.pathKey() });
  };

  const upsertMutation = useMutation(
    trpc.notes.upsert.mutationOptions({
      onSuccess: () => {
        invalidateAll();
        props.onDone();
      },
      onError: (err) => {
        setErrorText(err.message);
      },
    }),
  );

  const deleteMutation = useMutation(
    trpc.notes.delete.mutationOptions({
      onSuccess: () => {
        invalidateAll();
        props.onDone();
      },
      onError: (err) => {
        setErrorText(err.message);
      },
    }),
  );

  const busy = upsertMutation.isPending || deleteMutation.isPending;

  return (
    <form
      className="hn-form"
      onSubmit={(event) => {
        event.preventDefault();
        setErrorText(null);
        upsertMutation.mutate({
          targetUsername: props.username,
          tag,
          note,
          color,
          muted,
        });
      }}
    >
      <strong>Note for {props.username}</strong>

      {errorText !== null && (
        <div className="hn-banner hn-banner-error" role="alert">
          {errorText}
        </div>
      )}

      <div className="hn-field">
        <label htmlFor={`hn-note-tag-${props.username}`}>Tag</label>
        <input
          id={`hn-note-tag-${props.username}`}
          type="text"
          maxLength={24}
          placeholder="kernel dev"
          value={tag}
          onChange={(e) => {
            setTag(e.target.value);
          }}
        />
      </div>

      <div className="hn-field">
        <label htmlFor={`hn-note-text-${props.username}`}>Note</label>
        <textarea
          id={`hn-note-text-${props.username}`}
          rows={3}
          maxLength={500}
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
          }}
        />
      </div>

      <div className="hn-field">
        <span className="hn-field-label">Color</span>
        <div className="hn-inline" role="group" aria-label="Note tag color">
          {COLOR_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className="hn-swatch hn-note-chip"
              data-color={opt.value}
              aria-pressed={color === opt.value}
              onClick={() => {
                setColor(opt.value);
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <label className="hn-check">
        <input
          type="checkbox"
          checked={muted}
          onChange={(e) => {
            setMuted(e.target.checked);
          }}
        />
        Mute (collapse their comments)
      </label>

      <div className="hn-form-actions">
        <button type="submit" className="hn-btn" disabled={busy}>
          Save
        </button>
        <button
          type="button"
          className="hn-btn"
          disabled={busy}
          onClick={props.onDone}
        >
          Cancel
        </button>
        {props.existing !== null && (
          <button
            type="button"
            className="hn-btn hn-btn-danger"
            disabled={busy}
            onClick={() => {
              deleteMutation.mutate({ targetUsername: props.username });
            }}
          >
            Delete
          </button>
        )}
      </div>
    </form>
  );
}

export function UserBadge(props: {
  readonly username: string;
  readonly note: UserNoteDto | null;
  readonly isOp?: boolean;
  readonly authenticated: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [useSheet, setUseSheet] = useState(false);

  const handleClose = () => {
    setOpen(false);
  };

  const trigger = getNoteTriggerProps(props.username, props.note);
  const known = useKnownUser(props.username);

  return (
    <span className="hn-user-inline">
      <Link
        to="/user/$username"
        params={{ username: props.username }}
        className={props.isOp === true ? "hn-user-link is-op" : "hn-user-link"}
      >
        {props.username}
        {props.isOp === true ? " [op]" : ""}
      </Link>

      {known !== null && trigger.chipLabel === null && (
        <span className="hn-known-tag" title={known.about}>
          {known.tag}
        </span>
      )}

      {props.authenticated && !useSheet && (
        <Popover.Root
          open={open}
          onOpenChange={(nextOpen) => {
            if (nextOpen && isCompactViewport()) {
              setUseSheet(true);
            }
            setOpen(nextOpen);
          }}
        >
          <Popover.Trigger
            className={trigger.className}
            data-color={trigger.dataColor}
            title={trigger.title}
            aria-label={trigger.ariaLabel}
          >
            <NoteTriggerContent
              note={props.note}
              chipLabel={trigger.chipLabel}
            />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner sideOffset={6} align="start">
              <Popover.Popup className="hn-popover-popup">
                <NoteEditorForm
                  username={props.username}
                  existing={props.note}
                  onDone={handleClose}
                />
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}

      {props.authenticated && useSheet && (
        <>
          <button
            type="button"
            className={trigger.className}
            data-color={trigger.dataColor}
            title={trigger.title}
            aria-label={trigger.ariaLabel}
            onClick={() => {
              setOpen((prev) => !prev);
            }}
          >
            <NoteTriggerContent
              note={props.note}
              chipLabel={trigger.chipLabel}
            />
          </button>
          <Dialog.Root open={open} onOpenChange={setOpen}>
            <Dialog.Portal>
              <Dialog.Backdrop className="hn-dialog-backdrop" />
              <Dialog.Popup className="hn-dialog-popup is-sheet">
                <Dialog.Title className="sr-only">
                  Edit user note for {props.username}
                </Dialog.Title>
                <NoteEditorForm
                  username={props.username}
                  existing={props.note}
                  onDone={handleClose}
                />
              </Dialog.Popup>
            </Dialog.Portal>
          </Dialog.Root>
        </>
      )}
    </span>
  );
}
