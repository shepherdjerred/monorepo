import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { PlayerUuidSchema } from "@shepherdjerred/storm-stats/shared/contract.ts";
import { ApiError } from "./api.ts";

const FORUM = "https://ts-mc.net/storm-stats";

/** Staff data comes through the forum, which checks the viewer's account. */
export async function fetchForum<T>(
  path: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<T> {
  const response = await fetch(`${FORUM}/${path}`, {
    credentials: "include",
    cache: "no-store",
    signal,
    headers: { accept: "application/json" },
  });
  if (!response.ok)
    throw new ApiError(
      response.status === 403
        ? "Your forum account cannot view moderation records."
        : `Forum request failed (${String(response.status)}).`,
      response.status,
    );
  return schema.parse(await response.json());
}

const ForumViewerSchema = z.object({
  viewer: z
    .object({ id: z.number().int().positive(), username: z.string() })
    .nullable(),
  canView: z.boolean(),
  linkedPlayer: z
    .object({ uuid: PlayerUuidSchema, name: z.string() })
    .nullable()
    .optional(),
});

export function useForumViewer() {
  return useQuery({
    queryKey: ["storm-forum-viewer"],
    queryFn: ({ signal }) => fetchForum("viewer", ForumViewerSchema, signal),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  });
}
