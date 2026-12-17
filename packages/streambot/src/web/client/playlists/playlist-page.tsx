import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { requestFailure } from "@shepherdjerred/streambot/web/client/use-load.ts";
import { FailureNotice } from "@shepherdjerred/streambot/web/client/failure-notice.tsx";
import { SkeletonRows } from "@shepherdjerred/streambot/web/client/media/media-row.tsx";
import { useRemote } from "@shepherdjerred/streambot/web/client/remote.tsx";
import { AddLocal } from "./add-local.tsx";
import { AddPlaying } from "./add-playing.tsx";
import { PlaylistEntryRow } from "./playlist-entry.tsx";
import { PlaylistHeader } from "./playlist-header.tsx";
import { CoverDialog } from "./playlist-dialogs.tsx";
import {
  navigationNotice,
  PAGE_SIZE,
  playlistListItem,
  type PlaylistPage as Page,
} from "./playlist-model.ts";
import { usePlaylist, type PlaylistHandle } from "./use-playlist.ts";
import "@shepherdjerred/streambot/web/client/styles/home.css";
import "@shepherdjerred/streambot/web/client/styles/playlists.css";

type LinkedGuild =
  | { readonly status: "waiting" }
  | { readonly status: "ready"; readonly guildId: string }
  /** The link names another server, and the room follows the viewer's voice channel, which is elsewhere. */
  | {
      readonly status: "elsewhere";
      readonly linked: string;
      readonly voice: string;
    };

/**
 * A share link names its server; the page switches the remote to it and waits until the remote is
 * browsing it. While the viewer is in voice in a different server the remote cannot switch (the
 * room always follows the voice channel), so that case is reported instead of waited on.
 */
function useLinkedGuild(guild: string | null): LinkedGuild {
  const remote = useRemote();
  const linked =
    guild === null
      ? undefined
      : remote.me.guilds.find((entry) => entry.id === guild);
  const wanted = linked?.id ?? null;
  const voice = remote.room?.location?.guild ?? null;
  const blocked = wanted !== null && voice !== null && voice.id !== wanted;
  useEffect(() => {
    if (wanted !== null && !blocked && wanted !== remote.guildId)
      remote.chooseGuild(wanted);
  }, [wanted, blocked, remote]);
  if (remote.room === null) return { status: "waiting" };
  if (blocked && linked !== undefined)
    return { status: "elsewhere", linked: linked.name, voice: voice.name };
  return wanted === null || wanted === remote.guildId
    ? { status: "ready", guildId: remote.guildId }
    : { status: "waiting" };
}

function Paging(props: { page: Page; offset: number }) {
  const [params] = useSearchParams();
  const link = (offset: number) => {
    const next = new URLSearchParams(params);
    if (offset === 0) next.delete("offset");
    else next.set("offset", String(offset));
    const query = next.toString();
    return query === "" ? "?" : "?" + query;
  };
  const { count } = props.page;
  const from = Math.min(props.offset, count);
  const to = Math.min(props.offset + PAGE_SIZE, count);
  if (count <= PAGE_SIZE) return null;
  return (
    <nav className="playlist-paging btn-row" aria-label="Playlist pages">
      {props.offset > 0 && (
        <Link className="btn" to={link(Math.max(0, props.offset - PAGE_SIZE))}>
          Previous
        </Link>
      )}
      <span className="muted numeric">
        {from + 1}–{to} of {count}
      </span>
      {to < count && (
        <Link className="btn" to={link(props.offset + PAGE_SIZE)}>
          Next
        </Link>
      )}
    </nav>
  );
}

function Items(props: {
  page: Page;
  playlist: PlaylistHandle;
  offset: number;
  editing: boolean;
  onRemoved: () => void;
}) {
  const { page } = props;
  if (page.items.length === 0)
    return (
      <p className="empty-note">
        {page.owned
          ? page.kind === "music"
            ? "This playlist is empty. Choose Edit to add what is playing or local music, or import a link."
            : "This playlist is empty. Choose Edit to add what is playing, or import a link."
          : "This playlist is empty."}
      </p>
    );
  return (
    <ul className="rows" data-row-scope="playlist">
      {page.items.map((entry, index) => (
        <PlaylistEntryRow
          key={entry.id}
          entry={entry}
          kind={page.kind}
          index={props.offset + index}
          count={page.count}
          editing={props.editing}
          playlist={props.playlist}
          onRemoved={props.onRemoved}
        />
      ))}
    </ul>
  );
}

/** What Edit adds above the items: what is playing, local music, and the cover. */
function EditTools(props: { page: Page; playlist: PlaylistHandle }) {
  const { page } = props;
  const remote = useRemote();
  const [choosingCover, setChoosingCover] = useState(false);
  const transport = page.kind === "music" ? "listen" : "watch";
  // What plays in the viewer's room can only be added from inside the server being browsed, and
  // only from the destination this playlist plays on.
  const playing =
    remote.target?.guildId === remote.guildId
      ? (remote.room?.players.filter(
          (player) => player.current !== null && player.transport === transport,
        ) ?? [])
      : [];
  return (
    <div className="edit-tools" role="group" aria-label="Edit playlist">
      <div className="edit-tools-row btn-row">
        <AddPlaying players={playing} playlist={props.playlist} />
        <button
          type="button"
          className="btn btn-small"
          onClick={() => {
            setChoosingCover(true);
          }}
        >
          Choose cover…
        </button>
      </div>
      {page.kind === "music" && <AddLocal playlist={props.playlist} />}
      {choosingCover && (
        <CoverDialog
          page={page}
          playlist={props.playlist}
          onClose={() => {
            setChoosingCover(false);
          }}
        />
      )}
    </div>
  );
}

function Loaded(props: {
  page: Page;
  playlist: PlaylistHandle;
  offset: number;
  notice: string;
}) {
  const { page } = props;
  const remote = useRemote();
  const listen = remote.room?.capabilities.listen === true;
  const heading = useRef<HTMLHeadingElement>(null);
  const [imported, setImported] = useState("");
  const [editingWanted, setEditing] = useState(false);
  const editing = editingWanted && page.owned;
  const whole = playlistListItem(page, listen);
  const notice = imported === "" ? props.notice : imported;
  return (
    <>
      <PlaylistHeader
        page={page}
        playlist={props.playlist}
        whole={whole}
        heading={heading}
        onImported={setImported}
        editing={editing}
        onEditingChange={setEditing}
      />
      {notice !== "" && (
        <p className="status" role="status">
          {notice}
        </p>
      )}
      <section className="section" aria-labelledby="playlist-items">
        <div className="section-head">
          <h2 id="playlist-items" className="section-heading">
            {page.kind === "music" ? "Songs" : "Videos"}
          </h2>
        </div>
        {editing && <EditTools page={page} playlist={props.playlist} />}
        <Items
          page={page}
          playlist={props.playlist}
          offset={props.offset}
          editing={editing}
          onRemoved={() => {
            heading.current?.focus();
          }}
        />
      </section>
      <Paging page={page} offset={props.offset} />
    </>
  );
}

/**
 * One playlist: play it whole, edit it if it is yours, copy it if it is shared. Items page 50 at
 * a time through `?offset=`. Every edit carries the revision this page saw, so a playlist changed
 * elsewhere is refused with a Refresh instead of overwritten.
 */
export function PlaylistPage() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const location = useLocation();
  const offset = Math.max(0, Number.parseInt(params.get("offset") ?? "0", 10));
  const guild = params.get("guild");
  const linked = useLinkedGuild(
    guild !== null && /^\d+$/u.test(guild) ? guild : null,
  );
  const room = useRemote().room;
  const enabled = room?.capabilities.playlists === true;
  const playlist = usePlaylist(
    !enabled || id === "" || linked.status !== "ready" ? null : linked.guildId,
    id,
    Number.isNaN(offset) ? 0 : offset,
  );
  const { state } = playlist;
  if (linked.status === "elsewhere")
    return (
      <div className="page">
        <Link className="playlist-back" to="/playlists">
          ← Playlists
        </Link>
        <h1 className="page-heading" id="page-heading" tabIndex={-1}>
          Playlist
        </h1>
        <p className="empty-note">
          This playlist is in {linked.linked}. The remote follows your voice
          channel, which is in {linked.voice}. Leave it, or join a voice channel
          in {linked.linked}, and the playlist opens here.
        </p>
      </div>
    );
  if (room !== null && !enabled)
    return (
      <div className="page">
        <h1 className="page-heading" id="page-heading" tabIndex={-1}>
          Playlist
        </h1>
        <p className="empty-note">Playlists are not enabled in this server.</p>
      </div>
    );
  return (
    <div className="page" aria-busy={state.fetching}>
      <Link className="playlist-back" to="/playlists">
        ← Playlists
      </Link>
      <LoadingBlock
        values={{ page: state }}
        delayMs={0}
        minDurationMs={0}
        fallback={
          <ul className="rows">
            <SkeletonRows count={4} />
          </ul>
        }
        renderError={(errors) => (
          <>
            <h1 className="page-heading" id="page-heading" tabIndex={-1}>
              Playlist
            </h1>
            <p className="status">
              <FailureNotice
                failure={requestFailure(errors)}
                onRetry={playlist.retry}
              />
            </p>
          </>
        )}
      >
        {({ page }, meta) => (
          <>
            {meta.errors.length > 0 && (
              <p className="status">
                <FailureNotice
                  failure={requestFailure(meta.errors)}
                  onRetry={playlist.retry}
                />
              </p>
            )}
            <Loaded
              page={page}
              playlist={playlist}
              offset={Number.isNaN(offset) ? 0 : offset}
              notice={navigationNotice(location.state)}
            />
          </>
        )}
      </LoadingBlock>
    </div>
  );
}
