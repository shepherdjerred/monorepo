import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import {
  ciIdentity,
  fetchPipelineResponse,
  PipelineSchema,
} from "#infrastructure/qualification.ts";
import type { ImageRefreshSourceInput } from "./image-refresh-intents.ts";
import { boundedBody } from "#infrastructure/artifact-stores/oci-registry.ts";

type VerifierOptions = {
  origin: string;
  repositoryId: number;
  ciToken: string | undefined;
  githubToken: string | undefined;
  /** Only enable after frozen baseline and environment CAS are enforced at settlement. */
  allowVerifiedAncestor?: boolean;
  fetch?: (
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>;
};

/** An authoritative input changed; distinguish this from unavailable upstream evidence. */
export class StaleImageRefreshSource extends DeliveryError {
  constructor(message = "Image refresh inputs changed before settlement") {
    super("SOURCE_SUPERSEDED", message);
  }
}

async function githubJson(
  options: VerifierOptions,
  url: string,
): Promise<unknown> {
  if (options.githubToken === undefined)
    throw new DeliveryError(
      "PAUSED",
      "GitHub source verification credentials are not configured",
    );
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(url, {
      headers: {
        Authorization: `Bearer ${options.githubToken}`,
        Accept: "application/vnd.github+json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new DeliveryError("PAUSED", "GitHub source verification unavailable");
  }
  if (!response.ok)
    throw new DeliveryError(
      "PAUSED",
      `GitHub source verification unavailable (${String(response.status)})`,
    );
  try {
    return JSON.parse(
      new TextDecoder().decode(
        await boundedBody(
          response,
          8 * 1024 * 1024,
          "GitHub source comparison",
        ),
      ),
    ) as unknown;
  } catch {
    throw new DeliveryError(
      "PAUSED",
      "GitHub source verification returned invalid evidence",
    );
  }
}

/** Prove the verified source remains in current main's history, without assuming a moving tip is a buildable source. */
async function requireMainAncestry(options: VerifierOptions, source: string) {
  const sha = z.string().regex(/^[a-f0-9]{40}$/u);
  const head = z
    .object({ sha })
    .safeParse(
      await githubJson(
        options,
        "https://api.github.com/repos/shepherdjerred/monorepo/commits/main",
      ),
    );
  if (!head.success)
    throw new DeliveryError("PAUSED", "GitHub main source response is invalid");
  if (head.data.sha === source) return;
  if (options.allowVerifiedAncestor !== true)
    throw new StaleImageRefreshSource(
      "Current main advanced before the image refresh completed",
    );
  if (!sha.safeParse(source).success)
    throw new DeliveryError(
      "INVALID",
      "Image refresh source revision is invalid",
    );
  const raw = await githubJson(
    options,
    `https://api.github.com/repos/shepherdjerred/monorepo/compare/${source}...${head.data.sha}`,
  );
  const comparison = z
    .object({
      status: z.enum(["ahead", "behind", "diverged", "identical"]),
      base_commit: z.object({ sha }),
      merge_base_commit: z.object({ sha }),
      ahead_by: z.number().int().nonnegative(),
      behind_by: z.number().int().nonnegative(),
      total_commits: z.number().int().nonnegative(),
      commits: z.array(z.object({ sha })),
    })
    .safeParse(raw);
  if (!comparison.success)
    throw new DeliveryError("PAUSED", "GitHub ancestry evidence is incomplete");
  const evidence = comparison.data;
  if (evidence.base_commit.sha !== source)
    throw new DeliveryError(
      "PAUSED",
      "GitHub ancestry evidence names a different source",
    );
  if (
    evidence.merge_base_commit.sha !== source ||
    evidence.status === "behind" ||
    evidence.status === "diverged" ||
    evidence.behind_by !== 0
  )
    throw new StaleImageRefreshSource(
      "Verified source is not an ancestor of current main",
    );
  if (
    evidence.status !== "ahead" ||
    evidence.total_commits < 1 ||
    evidence.total_commits > 250 ||
    evidence.ahead_by !== evidence.total_commits ||
    evidence.commits.length !== evidence.total_commits ||
    evidence.commits.at(-1)?.sha !== head.data.sha
  )
    throw new DeliveryError(
      "PAUSED",
      "GitHub ancestry evidence is incomplete or truncated",
    );
}

async function readPipeline(options: VerifierOptions, ciUrl: string) {
  if (options.ciToken === undefined)
    throw new DeliveryError(
      "PAUSED",
      "CI verification credentials are not configured",
    );
  const identity = ciIdentity(ciUrl, options.origin, options.repositoryId);
  const response = await fetchPipelineResponse(
    {
      origin: options.origin,
      token: options.ciToken,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    },
    identity,
  );
  if (!response.ok)
    throw new DeliveryError(
      "PAUSED",
      `CI verification unavailable (${String(response.status)})`,
    );
  const pipeline = PipelineSchema.extend({
    ref: z.string(),
    workflows: z.array(z.object({ name: z.string(), state: z.string() })),
  }).parse(await response.json());
  if (pipeline.number !== identity.pipelineNumber)
    throw new DeliveryError("INVALID", "CI returned a different pipeline");
  return pipeline;
}

export function createImageRefreshVerifier(options: VerifierOptions) {
  async function source(input: ImageRefreshSourceInput) {
    const pipeline = await readPipeline(options, input.sourceCiUrl);
    if (
      pipeline.commit !== input.sourceRevision ||
      pipeline.branch !== "main" ||
      pipeline.ref !== "refs/heads/main" ||
      pipeline.event !== "push" ||
      pipeline.status !== "success" ||
      pipeline.finished <= 0 ||
      pipeline.workflows.some((workflow) => workflow.state !== "success") ||
      ["verify", "images", "helm-push", "delivery-publish"].some(
        (name) =>
          !pipeline.workflows.some((workflow) => workflow.name === name),
      )
    )
      throw new DeliveryError(
        "INVALID",
        "Image refresh source must be a successful exact main push pipeline",
      );
    await requireMainAncestry(options, input.sourceRevision);
  }
  return { source };
}
