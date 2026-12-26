import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@shepherdjerred/orange/shared/trpc-contract.ts";
import type { useTRPC } from "./trpc.ts";

type Outputs = inferRouterOutputs<AppRouter>;
type Feeds = Outputs["feeds"];

/**
 * A thread's story from a list the reader has already loaded, so its page can
 * show the title while the comments load.
 */
export function findListedStory(
  queryClient: QueryClient,
  trpc: ReturnType<typeof useTRPC>,
  itemId: number,
): Outputs["items"]["detail"] | undefined {
  const lists = queryClient.getQueriesData<Feeds["list"]>({
    queryKey: trpc.feeds.list.pathKey(),
  });
  const chrono = queryClient.getQueriesData<InfiniteData<Feeds["chrono"]>>({
    queryKey: trpc.feeds.chrono.pathKey(),
  });
  const story = [
    ...lists.flatMap(([, data]) => data?.items ?? []),
    ...chrono.flatMap(
      ([, data]) =>
        data?.pages.flatMap((page) => page.days.flatMap((day) => day.items)) ??
        [],
    ),
  ].find((item) => item.id === itemId);
  if (story === undefined) return undefined;
  return {
    ...story,
    parentId: null,
    storyId: null,
    storyTitle: null,
    categoryScores: [...story.categoryScores],
    mirrors: [...story.mirrors],
    textBlocks: [],
    previousVisit: null,
    newCommentIds: [],
    comments: [],
    source: "algolia",
  };
}
