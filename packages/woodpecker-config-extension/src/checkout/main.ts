import { z } from "zod";
import path from "node:path";
import { assertDeclaredCheckout } from "./declared.ts";
import { SourceCacheTierSchema } from "./admission.ts";
import { checkoutSource } from "./snapshot.ts";

const [cache, commit] = z
  .tuple([z.string().min(1), z.string()])
  .parse(Bun.argv.slice(2));
assertDeclaredCheckout(commit, Bun.env);
// checkout.sh names the descriptor holding this commit's exclusive lock only
// on a miss that may publish. Unlocking it lets waiting workflows proceed.
const commitLock = Bun.env["CI_SOURCE_COMMIT_LOCK_FD"];

/**
 * Bun passes a child only the descriptors its stdio array names, each at its
 * own index, so hand flock the locked descriptor at the same number.
 */
function unlock(descriptor: number) {
  const passed = Array.from({ length: descriptor - 2 }, (_, offset) =>
    offset + 3 === descriptor ? descriptor : "ignore",
  );
  const result = Bun.spawnSync(["flock", "--unlock", String(descriptor)], {
    stdio: ["ignore", "ignore", "inherit", ...passed],
  });
  if (result.exitCode !== 0)
    throw new Error("Could not release the source commit lock");
}
const result = await checkoutSource({
  cache:
    Bun.env["CI_SOURCE_CACHE_COLD"] === "true"
      ? path.join(process.cwd(), ".git", "ci-cold-source-cache")
      : cache,
  ...(Bun.env["CI_SOURCE_CACHE_COLD"] === "true" ? { seedCache: cache } : {}),
  commit,
  tier: SourceCacheTierSchema.parse(Bun.env["CI_SOURCE_CACHE_TIER"]),
  ...(commitLock === undefined
    ? {}
    : {
        releaseCommitLock: () => {
          unlock(z.coerce.number().int().min(3).max(9).parse(commitLock));
        },
      }),
  workspace: process.cwd(),
  repository: "https://github.com/shepherdjerred/monorepo.git",
  incremental: Bun.env["CI_SOURCE_INCREMENTAL"] === "true",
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
