/** Checks a release refiner result against GitHub instead of trusting the agent. */
import path from "node:path";
import { z } from "zod";

const changelogs = {
  "astro-opengraph-images": "packages/astro-opengraph-images/CHANGELOG.md",
  webring: "packages/webring/CHANGELOG.md",
  "helm-types": "packages/homelab/src/helm-types/CHANGELOG.md",
  "home-assistant": "packages/home-assistant/CHANGELOG.md",
};
const packageNames = z.enum([
  "astro-opengraph-images",
  "webring",
  "helm-types",
  "home-assistant",
]);
const refinerSubject =
  /^chore\(root\): refine release notes for \d{4}-\d{2}-\d{2}(?:\n|$)/u;

export const ReleaseRefinerResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("refined"),
      prNumber: z.number().int().positive(),
      packagesRefined: z
        .array(packageNames)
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
    isDraft: z.boolean(),
    isCrossRepository: z.literal(false),
    state: z.literal("OPEN"),
    baseRefName: z.literal("main"),
    headRefName: z.literal("release-please--branches--main"),
    headRefOid: z.string().regex(/^[0-9a-f]{40}$/),
    labels: z.array(z.object({ name: z.string() }).loose()),
    body: z.string(),
  })
  .loose();
const OpenReleasePrSchema = z
  .array(
    ReleasePrSchema.pick({
      number: true,
      isDraft: true,
      headRefName: true,
      headRefOid: true,
      isCrossRepository: true,
    }),
  )
  .max(1);
const CommitSchema = z
  .object({
    sha: z.string().regex(/^[0-9a-f]{40}$/),
    commit: z
      .object({
        author: z.object({
          name: z.string(),
          email: z.string(),
        }),
        message: z.string(),
      })
      .loose(),
    files: z.array(z.object({ filename: z.string() }).loose()),
  })
  .loose();

/** Runs a read-only command without agent credentials and returns its stdout. */
export type ReadCommand = (command: string[]) => Promise<string>;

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
    "number,isDraft,headRefName,headRefOid,isCrossRepository",
    "--limit",
    "2",
  ]);
  const raw: unknown = JSON.parse(stdout);
  return OpenReleasePrSchema.parse(raw);
}

/** Whether a human has marked the pending release PR ready. */
export async function hasReadyReleasePr(read: ReadCommand): Promise<boolean> {
  const prs = await listOpenReleasePrs(read);
  return prs.some((pr) => !pr.isDraft);
}

type Commit = z.infer<typeof CommitSchema>;

async function readCommit(read: ReadCommand, sha: string): Promise<Commit> {
  const commit = CommitSchema.parse(
    JSON.parse(
      await read(["gh", "api", `repos/shepherdjerred/monorepo/commits/${sha}`]),
    ),
  );
  if (commit.sha !== sha) throw new Error("Unexpected release commit SHA");
  return commit;
}

function isRefinerCommit({ commit }: Commit): boolean {
  return (
    commit.author.name === "release-please-refiner[bot]" &&
    commit.author.email === "release-please-refiner@users.noreply.github.com" &&
    refinerSubject.test(commit.message)
  );
}

/** Check the same release version as the prompt, pinned to the listed draft.
 * The final remote verification re-reads the PR after the immutable file reads.
 */
export async function inspectDraft(
  read: ReadCommand,
  pr: z.infer<typeof OpenReleasePrSchema>[number],
): Promise<"refine" | "verified" | "deferred"> {
  const commit = await readCommit(read, pr.headRefOid);
  if (!isRefinerCommit(commit)) return "refine";
  const files = new Set(commit.files.map((file) => file.filename));
  const packagesRefined = packageNames.options.filter((name) =>
    files.has(changelogs[name]),
  );
  if (packagesRefined.length === 0 || packagesRefined.length !== files.size)
    throw new Error("Release refinement changed unexpected files");
  const contents = (file: string) =>
    read([
      "gh",
      "api",
      `repos/shepherdjerred/monorepo/contents/${file}?ref=${pr.headRefOid}`,
      "-H",
      "Accept: application/vnd.github.raw+json",
    ]);
  const manifest = z
    .record(z.string(), z.string().min(1))
    .parse(JSON.parse(await contents(".release-please-manifest.json")));
  const summaries: string[] = [];
  for (const name of packagesRefined) {
    const file = changelogs[name];
    const heading = /^##[ \t]+([^\r\n]+)/mu.exec(await contents(file))?.[1];
    const version = manifest[path.posix.dirname(file)];
    if (version === undefined)
      throw new Error(`Missing release manifest entry for ${name}`);
    if (heading?.startsWith(`[${version}]`) !== true) return "refine";
    summaries.push(`<details><summary>${name}: ${version}</summary>`);
  }
  const current = await verifyRefinement(
    read,
    {
      status: "refined",
      prNumber: pr.number,
      commitSha: pr.headRefOid,
      packagesRefined,
    },
    commit,
  );
  if (!current.isDraft) return "deferred";
  if (
    !current.body.includes("Release notes hand-refined") ||
    summaries.some((summary) => !current.body.includes(summary))
  )
    throw new Error("Release PR body does not match the refined version");
  return "verified";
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
  await verifyRefinement(read, result);
}

async function verifyRefinement(
  read: ReadCommand,
  result: Extract<ReleaseRefinerResult, { status: "refined" }>,
  inspected?: Commit,
): Promise<z.infer<typeof ReleasePrSchema>> {
  const prStdout = await read([
    "gh",
    "pr",
    "view",
    result.prNumber.toString(),
    "--repo",
    "shepherdjerred/monorepo",
    "--json",
    "number,state,baseRefName,headRefName,headRefOid,labels,body,isDraft,isCrossRepository",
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

  const commit = inspected ?? (await readCommit(read, result.commitSha));
  const expectedFiles = new Set(
    result.packagesRefined.map((packageName) => changelogs[packageName]),
  );
  const actualFiles = new Set(commit.files.map((file) => file.filename));
  if (
    commit.sha !== result.commitSha ||
    !isRefinerCommit(commit) ||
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
  return releasePr;
}
