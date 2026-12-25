import { useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Popover } from "@base-ui/react/popover";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  NoteColor,
  UserNoteDto,
} from "@shepherdjerred/orange/shared/types.ts";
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

/** Edits a note beside `anchor`, or in a sheet on a small screen. */
export default function NoteEditor(props: {
  readonly username: string;
  readonly existing: UserNoteDto | null;
  readonly anchor: HTMLElement;
  readonly onClose: () => void;
}) {
  const { username, existing, anchor, onClose } = props;
  const [compact] = useState(isCompactViewport);
  const form = (
    <NoteEditorForm username={username} existing={existing} onDone={onClose} />
  );

  if (compact) {
    return (
      <Dialog.Root
        open
        onOpenChange={() => {
          onClose();
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="hn-dialog-backdrop" />
          <Dialog.Popup
            className="hn-dialog-popup is-sheet"
            finalFocus={() => anchor}
          >
            <Dialog.Title className="sr-only">
              Edit user note for {username}
            </Dialog.Title>
            {form}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }

  return (
    <Popover.Root
      open
      onOpenChange={(_open, { event }) => {
        // The button closes the editor itself when it is pressed again.
        const { target } = event;
        if (target instanceof Node && anchor.contains(target)) return;
        onClose();
      }}
    >
      <Popover.Portal>
        <Popover.Positioner anchor={anchor} sideOffset={6} align="start">
          <Popover.Popup
            className="hn-popover-popup"
            aria-label={`Note for ${username}`}
            finalFocus={() => anchor}
          >
            {form}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
