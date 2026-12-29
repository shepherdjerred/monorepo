import { z } from "zod";
import path from "node:path";
import { assertDeclaredCheckout } from "./declared.ts";
import { SourceCacheTierSchema } from "./admission.ts";
import { commitLockRelease } from "./commit-lock.ts";
import { checkoutSource } from "./snapshot.ts";

const [cache, commit] = z
  .tuple([z.string().min(1), z.string()])
  .parse(Bun.argv.slice(2));
assertDeclaredCheckout(commit, Bun.env);
const releaseCommitLock = commitLockRelease(
  Bun.env["CI_SOURCE_COMMIT_LOCK_FD"],
);
// Rollout compatibility, not a default: the emitter and this helper ship in
// one image, but a pipeline emitted before the tier existed names none. Its
// misses publish under the proposal ceiling, the lower of the two. A named
// tier that is not one of the two still fails.
const tier = SourceCacheTierSchema.parse(
  Bun.env["CI_SOURCE_CACHE_TIER"] ?? "proposal",
);
const cold = Bun.env["CI_SOURCE_CACHE_COLD"] === "true";
const compact = z
  .enum(["true", "false", "train", "pages"])
  .optional()
  .parse(Bun.env["CI_SOURCE_COMPACT"]);
const result = await checkoutSource({
  cache: cold
    ? path.join(process.cwd(), ".git", "ci-cold-source-cache")
    : cache,
  ...(cold ? { seedCache: cache } : {}),
  readOnlyCache: !cold && releaseCommitLock === undefined,
  commit,
  tier,
  ...(releaseCommitLock === undefined ? {} : { releaseCommitLock }),
  workspace: process.cwd(),
  repository: "https://github.com/shepherdjerred/monorepo.git",
  incremental: Bun.env["CI_SOURCE_INCREMENTAL"] === "true",
  compact:
    compact === "train" || compact === "pages" ? compact : compact === "true",
  ...(Bun.env["CI_GRADLE_SEED_IMAGE"] === undefined
    ? {}
    : {
        gradle: {
          root: "/woodpecker/workspace-seeds",
          image: z.string().min(1).parse(Bun.env["CI_GRADLE_SEED_IMAGE"]),
        },
      }),
  ...(Bun.env["CI_PREPARED_PROFILE"] === undefined
    ? {}
    : {
        prepared: {
          root: "/woodpecker/workspace-seeds",
          profile: z
            .enum(["verify", "browser"])
            .parse(Bun.env["CI_PREPARED_PROFILE"]),
          image: z.string().min(1).parse(Bun.env["CI_PREPARED_IMAGE"]),
        },
      }),
});
await Bun.write(
  Bun.stdout,
  `CI_CHECKOUT_DIAGNOSTIC ${JSON.stringify(result)}\n`,
);
