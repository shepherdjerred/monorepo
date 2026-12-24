import type { UpsertStoryEnrichmentInput } from "@shepherdjerred/orange/server/store-category-types.ts";
import type { StoryMirrorLink } from "@shepherdjerred/orange/shared/categories.ts";
import type {
  UpstreamComment,
  UpstreamStory,
} from "@shepherdjerred/orange/server/hn-upstream/types.ts";

export type ContentResolver = {
  readonly resolveStory: (input: {
    readonly story: UpstreamStory;
    readonly comments?: readonly UpstreamComment[] | undefined;
    readonly allowArticleFetch?: boolean | undefined;
  }) => Promise<UpsertStoryEnrichmentInput>;
  readonly harvestCommentMirrors: (input: {
    readonly storyUrl: string | null;
    readonly storyDomain: string | null;
    readonly comments: readonly UpstreamComment[];
  }) => readonly StoryMirrorLink[];
};
