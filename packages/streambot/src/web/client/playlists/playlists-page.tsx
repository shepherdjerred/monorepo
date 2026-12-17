import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import {
  PlaylistListSchema,
  PlaylistPageSchema,
} from "@shepherdjerred/streambot/music/playlist-contracts.ts";
import { apiUrl } from "@shepherdjerred/streambot/web/client/api.ts";
import { ItemSection } from "@shepherdjerred/streambot/web/client/media/item-section.tsx";
import { useRemote } from "@shepherdjerred/streambot/web/client/remote.tsx";
import type { Control } from "@shepherdjerred/streambot/web/client/use-control.ts";
import { useLoad } from "@shepherdjerred/streambot/web/client/use-load.ts";
import { PageHeading } from "@shepherdjerred/streambot/web/client/library/page-heading.tsx";
import {
  NewPlaylistDialog,
  type NewPlaylistChange,
} from "./new-playlist-dialog.tsx";
import { mutationTask, PLAYLISTS_URL } from "./playlist-api.ts";
import {
  parsePlaylistsSearch,
  playlistListItem,
  playlistPath,
  playlistRequest,
} from "./playlist-model.ts";
import "@shepherdjerred/streambot/web/client/styles/home.css";
import "@shepherdjerred/streambot/web/client/styles/playlists.css";

/** Old share links (`/playlists?guild=…&playlist=…`) open the playlist's own page. */
function useLegacyLink(playlist: string | null, guild: string | null): boolean {
  const navigate = useNavigate();
  useEffect(() => {
    if (playlist === null) return;
    const query =
      guild === null ? "" : "?" + new URLSearchParams({ guild }).toString();
    void navigate(playlistPath(playlist) + query, { replace: true });
  }, [navigate, playlist, guild]);
  return playlist !== null;
}

function Heading(props: { onNew?: () => void }) {
  return (
    <PageHeading
      title="Playlists"
      aside={
        props.onNew === undefined ? undefined : (
          <button type="button" className="btn" onClick={props.onNew}>
            <span className="glyph" aria-hidden="true">
              +
            </span>
            New playlist
          </button>
        )
      }
    />
  );
}

/**
 * Your playlists, then the ones shared in this server, as covers. New playlist opens a dialog to
 * start one (Music or Video, empty or imported from a link); a `?import=` link opens it filled in.
 */
export function PlaylistsPage() {
  const remote = useRemote();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const search = parsePlaylistsSearch(params);
  const redirecting = useLegacyLink(search.playlist, search.guild);
  const [creating, setCreating] = useState(search.importUrl !== "");
  const guildId = remote.room === null ? "" : remote.guildId;
  const enabled = remote.room?.capabilities.playlists === true;
  const listen = remote.room?.capabilities.listen === true;
  const active = enabled && guildId !== "" && !redirecting;
  const mine = useLoad(
    active ? apiUrl(PLAYLISTS_URL, { guildId, scope: "mine" }) : null,
    PlaylistListSchema,
  );
  const server = useLoad(
    active ? apiUrl(PLAYLISTS_URL, { guildId, scope: "server" }) : null,
    PlaylistListSchema,
  );
  if (redirecting) return null;
  if (!enabled && remote.room !== null)
    return (
      <div className="page">
        <Heading />
        <p className="empty-note">Playlists are not enabled in this server.</p>
      </div>
    );
  /** Creating or importing opens the new playlist, with any import note carried along. */
  const submit = (control: Control, change: NewPlaylistChange) => {
    control.run(
      mutationTask(
        remote,
        PlaylistPageSchema,
        () => ({
          ok: true,
          body: playlistRequest(remote.guildId, null, change),
        }),
        (page) => {
          void navigate(playlistPath(page.id), {
            state: { notice: page.notice ?? "" },
          });
          return "";
        },
      ),
    );
  };
  return (
    <div className="page">
      <Heading
        onNew={() => {
          setCreating(true);
        }}
      />
      {creating && (
        <NewPlaylistDialog
          key={search.importUrl}
          initialUrl={search.importUrl}
          submit={submit}
          onClose={() => {
            setCreating(false);
          }}
        />
      )}
      <ItemSection
        title="Your playlists"
        layout="cards"
        load={mine.state}
        onRetry={mine.retry}
        items={(data) => data.map((item) => playlistListItem(item, listen))}
        empty="You have no playlists yet. Choose New playlist to start one."
      />
      <ItemSection
        title="Shared in this server"
        layout="cards"
        load={server.state}
        onRetry={server.retry}
        items={(data) => data.map((item) => playlistListItem(item, listen))}
        empty="Nobody has shared a playlist here yet."
      />
    </div>
  );
}
