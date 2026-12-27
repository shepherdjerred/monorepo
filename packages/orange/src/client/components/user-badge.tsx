import { useState } from "react";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import { Link } from "@tanstack/react-router";
import { StickyNote, VolumeX } from "lucide-react";
import type { UserNoteDto } from "@shepherdjerred/orange/shared/types.ts";
import { useKnownUser } from "@shepherdjerred/orange/client/lib/known-users.ts";

const NoteEditor = queryComponent(
  "note-editor",
  () => import("./note-editor.tsx"),
  () => null,
);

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

export function UserBadge(props: {
  readonly username: string;
  readonly note: UserNoteDto | null;
  readonly isOp?: boolean;
  readonly authenticated: boolean;
}) {
  // The button the open editor belongs to.
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const trigger = getNoteTriggerProps(props.username, props.note);
  const known = useKnownUser(props.username);

  return (
    <span className="hn-user-inline">
      <Link
        to="/user/$username"
        params={{ username: props.username }}
        search={{ tab: undefined, page: 1 }}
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

      {props.authenticated && (
        <button
          type="button"
          className={trigger.className}
          data-color={trigger.dataColor}
          title={trigger.title}
          aria-label={trigger.ariaLabel}
          aria-haspopup="dialog"
          aria-expanded={anchor !== null}
          onClick={({ currentTarget }) => {
            setAnchor(anchor === null ? currentTarget : null);
          }}
        >
          <NoteTriggerContent note={props.note} chipLabel={trigger.chipLabel} />
        </button>
      )}
      {anchor !== null && (
        <NoteEditor
          username={props.username}
          existing={props.note}
          anchor={anchor}
          onClose={() => {
            setAnchor(null);
          }}
        />
      )}
    </span>
  );
}
