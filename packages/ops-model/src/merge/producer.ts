import { z } from "zod";
import type { MergeProducer } from "./index.ts";

/** These are the precise branch families emitted by the authorized publishers.
 * A producer's credential cannot authorize a sibling bot's branch. */
const branches: Record<MergeProducer, RegExp> = {
  "ci-image-pin":
    /^chore\/(?:ci-base|ci-playwright|ci-image-refresh-verifier|windows-cross-compiler(?:-winui)?)-pin-pending$/u,
  "cooklang-release": /^chore\/cooklang-version-bump-pending$/u,
  "data-dragon": /^chore\/scout-data-dragon-\d+\.\d+\.\d+$/u,
  "scout-champion-meta": /^chore\/scout-champion-meta-[0-9a-f]{12}$/u,
  "scout-lane-priors": /^chore\/scout-lane-priors-[0-9a-f]{12}$/u,
  "scout-tips": /^chore\/scout-tips-\d+\.\d+\.\d+$/u,
  "scout-queue-windows": /^chore\/scout-queue-windows$/u,
  "link-rot": /^chore\/link-rot-[0-9a-f]{8}$/u,
  "glitter-context":
    /^chore\/glitter-context-refresh-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
  renovate: /^chore\/renovate-bundle-[0-9a-f]{16}$/u,
};

const RepoSchema = z.object({
  full_name: z.literal("shepherdjerred/monorepo"),
});
const PublisherPullSchema = z.object({
  number: z.int().positive(),
  head: z.object({
    sha: z.string().regex(/^[a-f0-9]{40}$/u),
    ref: z.string(),
    repo: RepoSchema,
  }),
  base: z.object({ ref: z.literal("main"), repo: RepoSchema }),
  user: z.object({ login: z.string(), type: z.literal("Bot") }),
  state: z.literal("open"),
  draft: z.literal(false),
  merged: z.literal(false),
  stack: z.null().optional(),
  auto_merge: z.null(),
});

/** Check against an independent provider read at submission, prepare and dispatch. */
export function producerMember(
  producer: MergeProducer,
  login: string,
  pull: unknown,
) {
  const result = PublisherPullSchema.safeParse(pull);
  if (
    !result.success ||
    result.data.user.login !== login ||
    !branches[producer].test(result.data.head.ref)
  )
    return null;
  return { pr: result.data.number, headSha: result.data.head.sha };
}
