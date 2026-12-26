import { useState } from "react";
import { z } from "zod";
import {
  MuteFilterKindSchema,
  NoteColorSchema,
  UpsertUserNoteInputSchema,
  type MuteFilterDto,
  type NoteColor,
  type UserNoteDto,
} from "@shepherdjerred/orange/shared/types.ts";
import { UserBadge } from "@shepherdjerred/orange/client/components/user-badge.tsx";

const ImportPayloadSchema = z.object({
  notes: z.array(UpsertUserNoteInputSchema).default([]),
  muteFilters: z
    .array(
      z.object({
        kind: MuteFilterKindSchema,
        pattern: z.string().trim().min(1).max(120),
      }),
    )
    .optional(),
});

type ImportPayload = z.infer<typeof ImportPayloadSchema>;

function exportNotesJson(
  notes: readonly UserNoteDto[],
  filters: readonly MuteFilterDto[],
): void {
  const blob = new Blob(
    [
      JSON.stringify(
        {
          version: 1,
          exportedAt: new Date().toISOString(),
          notes: notes.map((n) => ({
            targetUsername: n.targetUsername,
            tag: n.tag ?? "",
            note: n.note,
            color: n.color,
            muted: n.muted,
          })),
          muteFilters: filters.map((f) => ({
            kind: f.kind,
            pattern: f.pattern,
          })),
        },
        null,
        2,
      ),
    ],
    { type: "application/json" },
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "orange-notes-export.json";
  link.click();
  URL.revokeObjectURL(url);
}

export function AddNoteSection(props: {
  readonly isPending: boolean;
  readonly onSave: (
    input: {
      readonly targetUsername: string;
      readonly tag: string;
      readonly note: string;
      readonly color: NoteColor;
      readonly muted: boolean;
    },
    onSaved: () => void,
  ) => void;
}) {
  const [newUser, setNewUser] = useState("");
  const [newTag, setNewTag] = useState("");
  const [newNote, setNewNote] = useState("");
  const [newColor, setNewColor] = useState<NoteColor>("AMBER");
  const [newMuted, setNewMuted] = useState(false);

  return (
    <section className="hn-block">
      <h2>Add a note</h2>
      <form
        className="hn-form"
        onSubmit={(e) => {
          e.preventDefault();
          props.onSave(
            {
              targetUsername: newUser,
              tag: newTag,
              note: newNote,
              color: newColor,
              muted: newMuted,
            },
            () => {
              setNewUser("");
              setNewTag("");
              setNewNote("");
              setNewMuted(false);
            },
          );
        }}
      >
        <div className="hn-field">
          <label htmlFor="notes-add-user">HN Username</label>
          <input
            id="notes-add-user"
            type="text"
            required
            placeholder="pg"
            value={newUser}
            onChange={(e) => {
              setNewUser(e.target.value);
            }}
          />
        </div>
        <div className="hn-field">
          <label htmlFor="notes-add-tag">Tag</label>
          <input
            id="notes-add-tag"
            type="text"
            maxLength={24}
            placeholder="rust"
            value={newTag}
            onChange={(e) => {
              setNewTag(e.target.value);
            }}
          />
        </div>

        <div className="hn-field">
          <label htmlFor="notes-add-body">Note</label>
          <textarea
            id="notes-add-body"
            rows={2}
            maxLength={500}
            value={newNote}
            onChange={(e) => {
              setNewNote(e.target.value);
            }}
          />
        </div>

        <div className="hn-form-actions">
          <label>
            Color:{" "}
            <select
              value={newColor}
              onChange={(e) => {
                setNewColor(NoteColorSchema.parse(e.target.value));
              }}
            >
              {NoteColorSchema.options.map((c) => (
                <option key={c} value={c}>
                  {c.toLowerCase()}
                </option>
              ))}
            </select>
          </label>
          <label className="hn-check">
            <input
              type="checkbox"
              checked={newMuted}
              onChange={(e) => {
                setNewMuted(e.target.checked);
              }}
            />
            Mute user
          </label>
          <button type="submit" className="hn-btn" disabled={props.isPending}>
            Save note
          </button>
        </div>
      </form>
    </section>
  );
}

export function SavedNotesSection(props: {
  readonly notes: readonly UserNoteDto[];
  readonly filters: readonly MuteFilterDto[];
  readonly onDeleteNote: (targetUsername: string) => void;
  readonly onImport: (payload: ImportPayload) => void;
  readonly onImportError: (message: string) => void;
}) {
  const [filterText, setFilterText] = useState("");

  const queryLower = filterText.trim().toLowerCase();
  const filteredNotes = props.notes.filter(
    (n) =>
      queryLower.length === 0 ||
      n.targetUsername.toLowerCase().includes(queryLower) ||
      (n.tag?.toLowerCase().includes(queryLower) ?? false) ||
      n.note.toLowerCase().includes(queryLower),
  );

  const importFile = async (file: File): Promise<void> => {
    try {
      const raw = await file.text();
      const parsed = ImportPayloadSchema.parse(JSON.parse(raw));
      props.onImport(parsed);
    } catch (error) {
      props.onImportError(
        error instanceof Error
          ? `Invalid import JSON: ${error.message}`
          : "Invalid import JSON",
      );
    }
  };

  return (
    <section className="hn-block">
      <h2>Your notes ({props.notes.length})</h2>
      <div className="hn-form-actions">
        <input
          type="search"
          aria-label="Filter user notes"
          placeholder="Filter notes…"
          value={filterText}
          onChange={(e) => {
            setFilterText(e.target.value);
          }}
        />
        <button
          type="button"
          className="hn-btn"
          onClick={() => {
            exportNotesJson(props.notes, props.filters);
          }}
        >
          Export
        </button>
        <label className="hn-btn">
          Import
          <input
            type="file"
            accept="application/json"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file === undefined) return;
              void importFile(file);
            }}
          />
        </label>
      </div>

      {filteredNotes.length === 0 ? (
        <p className="hn-hint">
          No notes. Add one here, or with the icon beside a username.
        </p>
      ) : (
        <ul className="hn-plain-list">
          {filteredNotes.map((entry) => (
            <li key={entry.id}>
              <div>
                <UserBadge
                  username={entry.targetUsername}
                  note={entry}
                  authenticated
                />
                {entry.note.length > 0 && <div>{entry.note}</div>}
              </div>
              <button
                type="button"
                className="hn-btn hn-btn-danger"
                onClick={() => {
                  props.onDeleteNote(entry.targetUsername);
                }}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
