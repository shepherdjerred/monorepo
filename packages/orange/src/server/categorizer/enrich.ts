import type { ContentResolver } from "@shepherdjerred/orange/server/content-resolver/types.ts";
import type {
  HnUpstream,
  UpstreamStory,
} from "@shepherdjerred/orange/server/hn-upstream/types.ts";
import type { StoryEnrichmentRecord } from "@shepherdjerred/orange/server/store-category-types.ts";
import type { HnStore } from "@shepherdjerred/orange/server/store-types.ts";

/** Re-read a thread once it passes each size, when gift links tend to appear. */
const COMMENT_CHECKPOINTS = [5, 25, 100] as const;

export function needsEnrichment(
  story: UpstreamStory,
  existing: StoryEnrichmentRecord | undefined,
): boolean {
  if (existing === undefined) return true;
  return COMMENT_CHECKPOINTS.some(
    (checkpoint) =>
      story.descendants >= checkpoint && existing.commentScanCount < checkpoint,
  );
}

export async function enrichStory(
  deps: {
    readonly store: HnStore;
    readonly upstream: HnUpstream;
    readonly resolver: ContentResolver;
  },
  story: UpstreamStory,
  allowArticleFetch: boolean,
): Promise<StoryEnrichmentRecord> {
  const detail =
    story.descendants > 0 ? await deps.upstream.getItemDetail(story.id) : null;
  const resolved = await deps.resolver.resolveStory({
    story,
    comments: detail?.comments ?? [],
    allowArticleFetch,
  });
  return deps.store.upsertStoryEnrichment({
    ...resolved,
    // HN counts deleted comments that the tree omits. Without the larger
    // number a story just past a checkpoint would be re-read every cycle.
    commentScanCount: Math.max(resolved.commentScanCount, story.descendants),
  });
}
