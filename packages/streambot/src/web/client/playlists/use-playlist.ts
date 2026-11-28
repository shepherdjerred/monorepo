import { useEffect, useRef } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { PlaylistPageSchema } from "@shepherdjerred/streambot/music/playlist-contracts.ts";
import {
  apiRequest,
  apiUrl,
} from "@shepherdjerred/streambot/web/client/api.ts";
import {
  legacyLoad,
  RequestFailure,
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
) {
  const silent = useRef(false);
  const revision = useRef<number | null>(null);
  const query = useQuery({
    queryKey: ["streambot-playlist", guildId, id, offset],
    enabled: guildId !== null,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      if (guildId === null)
        throw new Error("A disabled playlist request was executed");
      const result = await apiRequest(
        apiUrl(PLAYLISTS_URL, { guildId, id, offset: String(offset) }),
        PlaylistPageSchema,
        { signal },
      );
      if (!result.ok) throw new RequestFailure(result.failure);
      return result.data;
    },
  });
  useEffect(() => {
    if (query.data !== undefined) revision.current = query.data.revision;
    if (!query.isFetching) silent.current = false;
  }, [query.data, query.isFetching]);
  const loaded =
    query.isFetching && !silent.current
      ? Loaded.loading()
      : Loaded.strict(Loaded.fromQuery(query));
  const state = legacyLoad<PlaylistPage>(loaded);

  return {
    state,
    retry: () => {
      silent.current = false;
      if (guildId !== null) void query.refetch();
    },
    refresh: () => {
      silent.current = true;
      if (guildId !== null) void query.refetch();
    },
    /** Records the revision an edit produced. */
    adopt: (page: PlaylistPage) => {
      revision.current = page.revision;
    },
    target: () =>
      revision.current === null ? null : { id, revision: revision.current },
  };
}

export type PlaylistHandle = ReturnType<typeof usePlaylist>;
