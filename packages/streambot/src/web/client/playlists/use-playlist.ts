import { useEffect, useRef } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { PlaylistPageSchema } from "@shepherdjerred/streambot/music/playlist-contracts.ts";
import { apiUrl } from "@shepherdjerred/streambot/web/client/api.ts";
import {
  projectRequest,
  requestQuery,
} from "@shepherdjerred/streambot/web/client/use-load.ts";
import { PLAYLISTS_URL } from "./playlist-api.ts";
import type { PlaylistPage } from "./playlist-model.ts";

/**
 * One playlist page. `refresh` reloads it in place, keeping the items on screen (and each item's
 * own status line) until the new ones arrive. `revision` is the newest revision this viewer has
 * seen, which edits send; it moves forward as soon as an edit succeeds, before the reload lands,
 * so two quick edits do not collide with each other.
 */
export function usePlaylist(
  guildId: string | null,
  id: string,
  offset: number,
): PlaylistHandle {
  const revision = useRef<{
    id: string;
    guildId: string | null;
    value: number;
  } | null>(null);
  const query = useQuery({
    queryKey: ["streambot-playlist", guildId, id, offset],
    enabled: guildId !== null,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      if (guildId === null)
        throw new Error("A disabled playlist request was executed");
      return requestQuery(
        apiUrl(PLAYLISTS_URL, { guildId, id, offset: String(offset) }),
        PlaylistPageSchema,
        signal,
      );
    },
  });
  useEffect(() => {
    if (query.data?.kind === "allowed")
      revision.current = { id, guildId, value: query.data.data.revision };
  }, [query.data, id, guildId]);
  const state = projectRequest(Loaded.fromQuery(query));

  return {
    state,
    retry: () => {
      if (guildId !== null) void query.refetch();
    },
    refresh: () => {
      if (guildId !== null) void query.refetch();
    },
    /** Records the revision an edit produced. */
    adopt: (page: PlaylistPage) => {
      revision.current = { id, guildId, value: page.revision };
    },
    target: () =>
      state.status === "error" ||
      state.status === "loading" ||
      revision.current?.id !== id ||
      revision.current.guildId !== guildId
        ? null
        : { id, revision: revision.current.value },
  };
}

export type PlaylistHandle = {
  state: Loaded<PlaylistPage>;
  retry: () => void;
  refresh: () => void;
  adopt: (page: PlaylistPage) => void;
  target: () => { id: string; revision: number } | null;
};
