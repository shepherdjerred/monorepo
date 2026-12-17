import { useState } from "react";
import type { PlaylistKind } from "@shepherdjerred/streambot/music/playlist-contracts.ts";
import { useRemote } from "@shepherdjerred/streambot/web/client/remote.tsx";
import {
  useControl,
  type Control,
} from "@shepherdjerred/streambot/web/client/use-control.ts";
import { ActionDialog } from "./action-dialog.tsx";
import { importRefusal, refusal } from "./link-forms.tsx";
import type { PlaylistChange } from "./playlist-model.ts";
import "@shepherdjerred/streambot/web/client/styles/playlists.css";

export type NewPlaylistChange = PlaylistChange & {
  action: "create" | "import";
  kind: PlaylistKind;
};

const KINDS: readonly {
  value: PlaylistKind;
  label: string;
  glyph: string;
  hint: string;
}[] = [
  { value: "music", label: "Music", glyph: "♪", hint: "Plays with Listen" },
  { value: "video", label: "Video", glyph: "▶", hint: "Plays with Watch" },
];

/** A playlist that does not exist yet has no newer copy to reload. */
function nothingToRefresh(): void {
  // Intentionally empty.
}

/** Why the form cannot be sent yet, checked before the server is asked; null when it can be. */
export function newPlaylistRefusal(
  name: string,
  url: string,
  spotifyOff: boolean,
): string | null {
  if (url !== "") return importRefusal(url, spotifyOff);
  return name === "" ? "Name the playlist, or paste a link to import." : null;
}

/**
 * Starts a playlist: Music or Video first (it decides how the playlist plays and what it takes),
 * then a name, or a public Spotify or YouTube playlist link to copy in. The kind cannot change
 * later.
 */
export function NewPlaylistDialog(props: {
  initialUrl: string;
  submit: (control: Control, change: NewPlaylistChange) => void;
  onClose: () => void;
}) {
  const remote = useRemote();
  const control = useControl();
  const [kind, setKind] = useState<PlaylistKind>("music");
  const [name, setName] = useState("");
  const [url, setUrl] = useState(props.initialUrl);
  const spotifyOff = remote.room?.capabilities.spotifyLinks !== true;
  const importing = url.trim() !== "";
  return (
    <ActionDialog
      title="New playlist"
      description="Music plays with Listen and Video plays with Watch. You can’t change it later."
      control={control}
      submit={importing ? "Import" : "Create"}
      pendingLabel={importing ? "Importing…" : "Creating…"}
      onRefresh={nothingToRefresh}
      onClose={props.onClose}
      onSubmit={() => {
        const trimmedName = name.trim();
        const trimmedUrl = url.trim();
        const refused = newPlaylistRefusal(trimmedName, trimmedUrl, spotifyOff);
        if (refused !== null) {
          control.explain(refusal(refused));
          return;
        }
        props.submit(
          control,
          trimmedUrl === ""
            ? { action: "create", kind, name: trimmedName }
            : {
                action: "import",
                kind,
                url: trimmedUrl,
                ...(trimmedName === "" ? {} : { name: trimmedName }),
              },
        );
      }}
    >
      <fieldset className="kind-choice">
        <legend>Kind</legend>
        {KINDS.map((option) => (
          <label key={option.value} className="kind-option">
            <input
              type="radio"
              name="playlist-kind"
              value={option.value}
              checked={kind === option.value}
              onChange={() => {
                setKind(option.value);
              }}
            />
            <span className={"kind-label kind-" + option.value}>
              <span aria-hidden="true">{option.glyph}</span> {option.label}
            </span>
            <span className="muted kind-hint">{option.hint}</span>
          </label>
        ))}
      </fieldset>
      <label className="field">
        Name{importing ? " (optional)" : ""}
        <input
          maxLength={100}
          placeholder={importing ? "Uses the imported title" : "A good evening"}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </label>
      <label className="field">
        Import from a link (optional)
        <input
          type="url"
          maxLength={500}
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="https://open.spotify.com/playlist/…"
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
          }}
        />
      </label>
      <p className="muted playlist-hint">
        Import saves a one-time copy of a public Spotify playlist, album or
        track, or a YouTube playlist. To save what is playing, use Save as
        playlist on its player.
      </p>
    </ActionDialog>
  );
}
