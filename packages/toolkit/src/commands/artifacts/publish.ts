import {
  ArtifactDetailSchema,
  type ArtifactDetail,
} from "@shepherdjerred/artifacts/procedures";
import { boardSlugFor } from "#lib/artifacts/boards.ts";
import { ArtifactsCliError, EXIT, usageError } from "#lib/artifacts/errors.ts";
import { buildSource, type ArtifactSource } from "#lib/artifacts/manifest.ts";
import {
  idempotencyKey,
  PublishConflictError,
  unchangedVersion,
  uploadVersion,
  type UploadResult,
} from "#lib/artifacts/upload.ts";
import { callOptions, type ArtifactsClient } from "#lib/artifacts/client.ts";
import {
  frameSize,
  parsePublishArgs,
  resolveBoardTitle,
  titlesFor,
  validatePlan,
  type Plan,
} from "./publish-plan.ts";
import type { Runtime } from "./runtime.ts";

export const PUBLISH_HELP = `toolkit artifacts publish <path...> [OPTIONS]

Publish files or a site to the artifacts service and print the review URL.
A file is its own entry; a directory needs index.html and becomes a site.
Several paths publish several artifacts to one board.

Options:
  --board <slug>            Board to publish to (default: named after the
                            artifact, or <repo>-<yyyy-mm-dd> for several paths)
  --board-title <text>      Human-readable board title (default: humanized slug
                            or single-artifact --title)
  --description <text>      Short board description shown in the inbox
  --title <text>            Artifact title (one path only; default: file name)
  --note-file <file|->      Version note shown to the reviewer
  --label <A|B|C|D|E>       Concept label, one per path (repeat or comma-list)
  --viewport <WxH>          Fixed viewport for html/site, e.g. 1440x900
  --version-of <artifactId> Publish a new version of an existing artifact
  --kind <kind>             html|site|image|video|pdf|markdown|cast|mermaid|file
  --idempotency-key <key>   Reuse to make a retry resume (default: derived)
  --url <url>               Service URL (default: ARTIFACTS_URL or config)
  --json                    One JSON object on stdout

Exit: 0 published, 2 usage or service error (a stale --version-of included).
`;

type Published = { title: string; result: UploadResult };

function conflictFix(error: PublishConflictError, artifactId: string): string {
  return `${error.message} Run \`toolkit artifacts show ${artifactId}\` to see what is published now, fold those changes into yours, and publish again with \`--version-of ${artifactId}\`.`;
}

async function loadCurrent(
  runtime: Runtime,
  client: ArtifactsClient,
  id: string,
) {
  try {
    return ArtifactDetailSchema.parse(
      await client.trpc.artifacts.get.query(
        { id },
        callOptions(runtime.signal),
      ),
    );
  } catch (error) {
    throw client.explain(error);
  }
}

/** Everything decided before the first byte is sent. */
type Prepared = {
  plan: Plan;
  client: ArtifactsClient;
  sources: ArtifactSource[];
  titles: string[];
  board: string;
  boardTitle: string;
  workspaceKey: string;
  current: ArtifactDetail | null;
};

async function prepare(
  args: string[],
  runtime: Runtime,
): Promise<Prepared | "help"> {
  const { values, positionals } = parsePublishArgs(args);
  if (values.help) return "help";
  const plan = await validatePlan(values, positionals, runtime);
  const sources: ArtifactSource[] = [];
  for (const input of plan.paths)
    sources.push(await buildSource(input, { kind: plan.kind }));

  const client = await runtime.connect({ url: values.url, actor: "required" });
  const { actor } = client;
  if (actor === null) throw usageError("Publishing needs a caller identity.");
  const current =
    plan.versionOf === undefined
      ? null
      : await loadCurrent(runtime, client, plan.versionOf);
  if (current?.kind === "workbook")
    throw usageError(
      "Use `toolkit artifacts workbook apply` to revise native workbooks.",
    );
  if (
    current !== null &&
    plan.board !== undefined &&
    plan.board !== current.boardSlug
  )
    throw usageError(
      `Artifact ${current.id} is on board ${current.boardSlug}, not ${plan.board}.`,
    );

  const titles = titlesFor(plan, sources, current);
  const firstTitle = titles[0] ?? "artifact";
  const now = runtime.now();
  const several = sources.length > 1;
  return {
    plan,
    client,
    sources,
    titles,
    workspaceKey: actor.workspaceKey ?? actor.key,
    current,
    board:
      current?.boardSlug ??
      boardSlugFor({
        board: plan.board,
        pathCount: sources.length,
        firstTitle,
        worktree: runtime.workspace,
        now,
      }),
    boardTitle: resolveBoardTitle({
      plan,
      several,
      firstTitle,
      workspace: runtime.workspace,
      now,
    }),
  };
}

function keyFor(prepared: Prepared, index: number, digest: string): string {
  const { plan, sources, board, workspaceKey, current, titles } = prepared;
  if (plan.key !== undefined)
    return sources.length === 1 ? plan.key : `${plan.key}-${String(index + 1)}`;
  return idempotencyKey({
    workspaceKey,
    board,
    target:
      current === null
        ? `new:${titles[index] ?? ""}`
        : `${current.id}@${current.currentVersion?.id ?? "none"}`,
    digest,
  });
}

async function publishOne(
  runtime: Runtime,
  prepared: Prepared,
  index: number,
  previous: string | undefined,
): Promise<Published> {
  const { plan, client, sources, titles, board, current } = prepared;
  const source = sources[index];
  const title = titles[index];
  if (source === undefined || title === undefined)
    throw new Error("missing source");
  const fixed = source.kind === "html" || source.kind === "site";
  const unchanged =
    current === null
      ? null
      : unchangedVersion(client, current, source, {
          note: plan.note,
          viewport: fixed ? plan.viewport : undefined,
        });
  if (unchanged !== null) return { title, result: unchanged };
  const result = await uploadVersion(
    client,
    source,
    {
      board,
      boardTitle: current === null ? prepared.boardTitle : undefined,
      boardDescription: plan.description,
      title,
      kind: current === null ? source.kind : plan.kind,
      artifactId: current?.id,
      expectedCurrentVersionId: current?.currentVersion?.id ?? null,
      idempotencyKey: keyFor(prepared, index, source.digest),
      note: plan.note,
      viewport: fixed ? plan.viewport : undefined,
      placement:
        current === null
          ? {
              ...frameSize(source.kind, plan.viewport),
              ...(previous === undefined ? {} : { rightOf: previous }),
            }
          : undefined,
    },
    { ...runtime.upload, signal: runtime.signal },
  );
  return { title, result };
}

/** Explains a failure partway through, naming what was already published. */
function withProgress(
  failure: unknown,
  published: readonly Published[],
  artifactId = "<artifactId>",
): unknown {
  if (failure instanceof PublishConflictError)
    return new PublishConflictError(
      failure.currentVersionId,
      conflictFix(failure, artifactId),
    );
  return published.length === 0 || !(failure instanceof ArtifactsCliError)
    ? failure
    : new ArtifactsCliError(
        failure.kind,
        `${failure.message}\nPublished before the failure: ${published.map((entry) => entry.result.reviewUrl).join(", ")}`,
        { cause: failure },
      );
}

async function publishAll(
  runtime: Runtime,
  prepared: Prepared,
): Promise<Published[]> {
  const { client, sources, plan } = prepared;
  const published: Published[] = [];
  try {
    for (const index of sources.keys())
      published.push(
        await publishOne(
          runtime,
          prepared,
          index,
          published.at(-1)?.result.artifactId,
        ),
      );
  } catch (error) {
    throw withProgress(client.explain(error), published, plan.versionOf);
  }
  return published;
}

export async function publishCommand(
  args: string[],
  runtime: Runtime,
): Promise<number> {
  const prepared = await prepare(args, runtime);
  if (prepared === "help") {
    await runtime.io.stdout(PUBLISH_HELP);
    return EXIT.ok;
  }
  const { plan, board } = prepared;
  const published = await publishAll(runtime, prepared);
  await runtime.io.stdout(
    renderPublished(published, board, plan.versionOf, plan.json),
  );
  return EXIT.ok;
}

const NEXT = "toolkit artifacts wait";

function renderPublished(
  published: readonly Published[],
  board: string,
  versionOf: string | undefined,
  json: boolean,
): string {
  const last = published.at(-1);
  if (last === undefined) throw new Error("nothing was published");
  const boardUrl = last.result.boardUrl;
  const deduplicated = published.every((entry) => entry.result.deduplicated);
  if (json)
    return `${JSON.stringify({
      artifacts: published.map(({ result }) => ({
        id: result.artifactId,
        version: result.number,
        reviewUrl: result.reviewUrl,
      })),
      board: { slug: board, url: boardUrl },
      deduplicated,
      next: NEXT,
    })}\n`;
  const lines = published.map(
    ({ title, result }) =>
      `Review: ${result.reviewUrl}${published.length > 1 ? `   (${title} v${String(result.number)})` : ""}`,
  );
  lines.push(`Board: ${boardUrl}`);
  if (deduplicated)
    lines.push(
      "Unchanged: this exact content was already published, so nothing new was created.",
    );
  lines.push(
    `Next: ${NEXT}   (blocks until the reviewer comments${versionOf === undefined ? "" : "; then publish the fix with --version-of"})`,
  );
  return `${lines.join("\n")}\n`;
}
