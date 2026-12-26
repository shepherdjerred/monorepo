/** Checks a release refiner result against GitHub instead of trusting the agent. */
import { z } from "zod";

export const ReleaseRefinerResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("refined"),
      prNumber: z.number().int().positive(),
      packagesRefined: z
        .array(
          z.enum([
            "astro-opengraph-images",
            "webring",
            "helm-types",
            "home-assistant",
          ]),
        )
        .min(1)
        .refine(
          (packages) => new Set(packages).size === packages.length,
          "packagesRefined must contain unique package names",
        ),
      commitSha: z.string().regex(/^[0-9a-f]{40}$/),
    })
    .strict(),
  z.object({ status: z.literal("no-open-release-pr") }).strict(),
  z.object({ status: z.literal("deferred") }).strict(),
]);
export type ReleaseRefinerResult = z.infer<typeof ReleaseRefinerResultSchema>;

const ReleasePrSchema = z
  .object({
    number: z.number().int().positive(),
    state: z.literal("OPEN"),
    baseRefName: z.literal("main"),
    headRefName: z.literal("release-please--branches--main"),
    headRefOid: z.string().regex(/^[0-9a-f]{40}$/),
    labels: z.array(z.object({ name: z.string() }).loose()),
    body: z.string(),
  })
  .loose();
const OpenReleasePrSchema = z.array(
  z
    .object({ number: z.number().int().positive(), isDraft: z.boolean() })
    .loose(),
);
const RefinerCommitSchema = z
  .object({
    sha: z.string().regex(/^[0-9a-f]{40}$/),
    commit: z
      .object({
        author: z.object({
          name: z.literal("release-please-refiner[bot]"),
          email: z.literal("release-please-refiner@users.noreply.github.com"),
        }),
        message: z.string(),
      })
      .loose(),
    files: z.array(z.object({ filename: z.string() }).loose()),
  })
  .loose();

/** Runs a read-only command without agent credentials and returns its stdout. */
export type ReadCommand = (command: string[]) => Promise<string>;

function packageChangelog(
  packageName:
    | "astro-opengraph-images"
    | "webring"
    | "helm-types"
    | "home-assistant",
): string {
  switch (packageName) {
    case "astro-opengraph-images":
      return "packages/astro-opengraph-images/CHANGELOG.md";
    case "webring":
      return "packages/webring/CHANGELOG.md";
    case "helm-types":
      return "packages/homelab/src/helm-types/CHANGELOG.md";
    case "home-assistant":
      return "packages/home-assistant/CHANGELOG.md";
  }
}

export async function listOpenReleasePrs(
  read: ReadCommand,
): Promise<z.infer<typeof OpenReleasePrSchema>> {
  const stdout = await read([
    "gh",
    "pr",
    "list",
    "--repo",
    "shepherdjerred/monorepo",
    "--base",
    "main",
    "--label",
    "autorelease: pending",
    "--state",
    "open",
    "--json",
    "number,isDraft",
    "--limit",
    "1",
  ]);
  const raw: unknown = JSON.parse(stdout);
  return OpenReleasePrSchema.parse(raw);
}

/** Whether a human has marked the pending release PR ready. */
export async function hasReadyReleasePr(read: ReadCommand): Promise<boolean> {
  const prs = await listOpenReleasePrs(read);
  return prs.some((pr) => !pr.isDraft);
}

export async function verifyReleaseRefinerResult(
  read: ReadCommand,
  result: ReleaseRefinerResult,
): Promise<void> {
  if (result.status === "deferred") {
    if (!(await hasReadyReleasePr(read)))
      throw new Error("Refiner deferred without a ready PR");
    return;
  }
  if (result.status === "no-open-release-pr") {
    const openReleasePrs = await listOpenReleasePrs(read);
    if (openReleasePrs.length > 0) {
      throw new Error(
        "Release refiner reported no open release PR, but GitHub has one",
      );
    }
    return;
  }

  const prStdout = await read([
    "gh",
    "pr",
    "view",
    result.prNumber.toString(),
    "--repo",
    "shepherdjerred/monorepo",
    "--json",
    "number,state,baseRefName,headRefName,headRefOid,labels,body",
  ]);
  const releasePr = ReleasePrSchema.parse(JSON.parse(prStdout));
  if (
    releasePr.number !== result.prNumber ||
    releasePr.headRefOid !== result.commitSha ||
    !releasePr.labels.some((label) => label.name === "autorelease: pending")
  ) {
    throw new Error(
      "Release refiner result does not match the open pending release PR head",
    );
  }

  const commitStdout = await read([
    "gh",
    "api",
    `repos/shepherdjerred/monorepo/commits/${result.commitSha}`,
  ]);
  const commit = RefinerCommitSchema.parse(JSON.parse(commitStdout));
  const expectedFiles = new Set(
    result.packagesRefined.map((packageName) => packageChangelog(packageName)),
  );
  const actualFiles = new Set(commit.files.map((file) => file.filename));
  if (
    commit.sha !== result.commitSha ||
    !/^chore\(root\): refine release notes for \d{4}-\d{2}-\d{2}(?:\n|$)/.test(
      commit.commit.message,
    ) ||
    actualFiles.size !== expectedFiles.size ||
    [...actualFiles].some((file) => !expectedFiles.has(file)) ||
    result.packagesRefined.some(
      (packageName) =>
        !releasePr.body.includes(`<details><summary>${packageName}:`),
    )
  ) {
    throw new Error(
      "Release refiner result does not match the remote refiner commit and PR body",
    );
  }
}
