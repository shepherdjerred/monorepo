import { z } from "zod";
import { getJson, nextCursor, type BillingFetch } from "./http.ts";

export type OpenAiBillingPath =
  | "costs"
  | "usage/completions"
  | "usage/decisions";

function createOpenAiPageSchema<RESULT extends z.ZodType>(result: RESULT) {
  return z
    .object({
      data: z.array(
        z
          .object({
            start_time: z.number().int().nonnegative(),
            results: z.array(result),
          })
          .loose(),
      ),
      has_more: z.boolean(),
      next_page: z.string().min(1).nullable(),
    })
    .loose();
}

export async function openAiPages<RESULT extends z.ZodType>(input: {
  readonly path: OpenAiBillingPath;
  readonly params: Record<string, string | readonly string[]>;
  readonly makeUrl: (
    path: OpenAiBillingPath,
    params: Record<string, string | readonly string[]>,
    cursor?: string,
  ) => URL;
  readonly schema: RESULT;
  readonly adminKey: string;
  readonly fetcher: BillingFetch;
  readonly cancellationSignal: AbortSignal | undefined;
}): Promise<{ startTime: number; result: z.infer<RESULT> }[]> {
  const rows: { startTime: number; result: z.infer<RESULT> }[] = [];
  const PageSchema = createOpenAiPageSchema(input.schema);
  let cursor: string | undefined;
  do {
    const page = PageSchema.parse(
      await getJson({
        url: input.makeUrl(input.path, input.params, cursor),
        headers: { authorization: `Bearer ${input.adminKey}` },
        fetcher: input.fetcher,
        cancellationSignal: input.cancellationSignal,
        provider: "OpenAI",
      }),
    );
    rows.push(
      ...page.data.flatMap((bucket) =>
        bucket.results.map((result) => ({
          startTime: bucket.start_time,
          result,
        })),
      ),
    );
    cursor = nextCursor("OpenAI", page.has_more, page.next_page);
  } while (cursor !== undefined);
  return rows;
}

export type OpenAiProjectCap = {
  readonly projectId: string;
  readonly account: string;
  readonly capUsd: number;
};

const ProjectSpendLimitSchema = z.object({
  threshold_amount: z.number().int().nonnegative(),
  currency: z.literal("USD"),
  interval: z.literal("month"),
});

export async function fetchSingleOpenAiProjectCap(input: {
  readonly id: string;
  readonly url: URL;
  readonly account: string;
  readonly adminKey: string;
  readonly fetcher: BillingFetch;
  readonly cancellationSignal: AbortSignal | undefined;
}): Promise<OpenAiProjectCap | null> {
  const timeout = AbortSignal.timeout(10_000);
  const response = await input.fetcher(input.url, {
    headers: { authorization: `Bearer ${input.adminKey}` },
    signal:
      input.cancellationSignal === undefined
        ? timeout
        : AbortSignal.any([input.cancellationSignal, timeout]),
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(
      `OpenAI project cap request returned HTTP ${String(response.status)}`,
    );
  }
  const data = ProjectSpendLimitSchema.parse(await response.json());
  return {
    projectId: input.id,
    account: input.account,
    capUsd: data.threshold_amount / 100,
  };
}
