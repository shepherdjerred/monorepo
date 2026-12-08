import { useState } from "react";
import {
  apiRequest,
  apiUrl,
} from "@shepherdjerred/streambot/web/client/api.ts";
import { useRemote } from "@shepherdjerred/streambot/web/client/remote.tsx";
import { useControl } from "@shepherdjerred/streambot/web/client/use-control.ts";
import { PlaylistPageSchema } from "@shepherdjerred/streambot/music/playlist-contracts.ts";
import {
  SearchResponseSchema,
  type Row,
} from "@shepherdjerred/streambot/web/shared/search-contracts.ts";
import { ChangeStatus } from "./change-status.tsx";
import { mutationTask } from "./playlist-api.ts";
import { playlistRequest } from "./playlist-model.ts";
import type { PlaylistHandle } from "./use-playlist.ts";

/** Local audio files from a library search that a playlist can take. */
export function addableRows(rows: readonly Row[]): Row[] {
  return rows.filter((row) => row.playlistSelectionId !== undefined);
}

/**
 * Searches the server's local music library and adds a chosen file to this playlist. A local
 * file is stored as a saved file source, so it plays beside streaming songs.
 */
export function AddLocal(props: { playlist: PlaylistHandle }) {
  const remote = useRemote();
  const control = useControl();
  const search = useControl();
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<readonly Row[] | null>(null);
  const run = () => {
    const typed = query.trim();
    if (typed === "" || search.pending) return;
    search.run(async (signal) => {
      const result = await apiRequest(
        apiUrl("/api/search/v2", {
          guildId: remote.guildId,
          kind: "library",
          q: typed,
        }),
        SearchResponseSchema,
        { signal },
      );
      if (!result.ok) return { ok: false, failure: result.failure };
      const found = addableRows(result.data.items);
      setRows(found);
      return {
        ok: true,
        message:
          found.length === 0
            ? "No local music matches."
            : String(found.length) + " local music matches.",
      };
    });
  };
  const add = (row: Row) => {
    if (control.pending || row.playlistSelectionId === undefined) return;
    const { playlistSelectionId } = row;
    control.run(
      mutationTask(
        remote,
        PlaylistPageSchema,
        () => {
          const target = props.playlist.target();
          if (target === null)
            return {
              ok: false,
              failure: {
                status: 0,
                code: "playlist_changed",
                message: "This playlist is still loading.",
                reference: null,
              },
            };
          return {
            ok: true,
            body: playlistRequest(remote.guildId, target, {
              action: "add",
              selectionId: playlistSelectionId,
            }),
          };
        },
        (page) => {
          props.playlist.adopt(page);
          props.playlist.refresh();
          return "Added “" + row.title + "”.";
        },
      ),
    );
  };
  return (
    <div className="add-local">
      <form
        className="playlist-form"
        aria-label="Add local music"
        onSubmit={(event) => {
          event.preventDefault();
          run();
        }}
      >
        <label className="field">
          Add local music
          <input
            type="search"
            maxLength={100}
            placeholder="Title in the music library"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </label>
        <button
          type="submit"
          className="btn btn-small"
          aria-busy={search.pending}
          aria-disabled={search.pending}
        >
          {search.pending ? "Searching…" : "Search"}
        </button>
      </form>
      {rows !== null && rows.length > 0 && (
        <ul className="add-local-results">
          {rows.map((row) => (
            <li key={row.id}>
              <span>
                {row.title}
                {row.subtitle === undefined ? "" : " · " + row.subtitle}
              </span>
              <button
                type="button"
                className="btn btn-small"
                aria-disabled={control.pending}
                aria-label={"Add " + row.title + " to this playlist"}
                onClick={() => {
                  add(row);
                }}
              >
                Add
              </button>
            </li>
          ))}
        </ul>
      )}
      <ChangeStatus control={search} onRefresh={props.playlist.refresh} />
      <ChangeStatus control={control} onRefresh={props.playlist.refresh} />
    </div>
  );
}
