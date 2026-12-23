import { AgentKeySchema } from "@shepherdjerred/agent-identity/schema";
import { z } from "zod";

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type HttpTarget = {
  readonly baseUrl: string;
  readonly token: string;
  readonly fetch: FetchLike;
  readonly signal: AbortSignal | undefined;
};

const TrpcEnvelopeSchema = z.object({
  result: z.object({
    data: z.unknown(),
  }),
});

function trimTrailingSlashes(url: string): string {
  return url.replace(/\/+$/u, "");
}

export async function fetchDeliveryJson<T>(
  target: HttpTarget,
  path: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const cleanPath = path.replace(/^\/+/u, "");
  const url = `${trimTrailingSlashes(target.baseUrl)}/api/v1/${cleanPath}`;
  const response = await target.fetch(url, {
    method: "GET",
    headers: {
      authorization: `Bearer ${target.token}`,
      accept: "application/json",
    },
    ...(target.signal === undefined ? {} : { signal: target.signal }),
  });
  if (!response.ok) {
    throw new Error(
      `Delivery API GET ${path} returned HTTP ${String(response.status)}`,
    );
  }
  return schema.parse(await response.json());
}

export async function fetchAgentsQuery<T>(
  target: HttpTarget,
  procedure: string,
  input: unknown,
  schema: z.ZodType<T>,
): Promise<T> {
  const encodedInput = encodeURIComponent(JSON.stringify(input));
  const url = `${trimTrailingSlashes(target.baseUrl)}/trpc/${procedure}?input=${encodedInput}`;
  const response = await target.fetch(url, {
    method: "GET",
    headers: {
      authorization: `Bearer ${target.token}`,
      accept: "application/json",
    },
    ...(target.signal === undefined ? {} : { signal: target.signal }),
  });
  if (!response.ok) {
    throw new Error(
      `Agents API query ${procedure} returned HTTP ${String(response.status)}`,
    );
  }
  const envelope = TrpcEnvelopeSchema.parse(await response.json());
  return schema.parse(envelope.result.data);
}

export async function fetchAgentsMutation<T>(
  target: HttpTarget,
  procedure: string,
  input: unknown,
  schema: z.ZodType<T>,
): Promise<T> {
  const url = `${trimTrailingSlashes(target.baseUrl)}/trpc/${procedure}`;
  const response = await target.fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${target.token}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify(input),
    ...(target.signal === undefined ? {} : { signal: target.signal }),
  });
  if (!response.ok) {
    throw new Error(
      `Agents API mutation ${procedure} returned HTTP ${String(response.status)}`,
    );
  }
  const envelope = TrpcEnvelopeSchema.parse(await response.json());
  return schema.parse(envelope.result.data);
}

const BuildItemSchema = z.object({
  id: z.string().min(1),
  serviceId: z.string().min(1),
  sourceRevision: z.string().min(7),
  ciUrl: z.string().nullable().optional(),
  status: z.string().min(1),
});
export type BuildItem = z.infer<typeof BuildItemSchema>;

export const BuildPageSchema = z.object({
  items: z.array(BuildItemSchema),
  nextCursor: z.string().nullable().optional(),
});

export const TraceDeploymentSchema = z.object({
  id: z.string().min(1),
  environmentId: z.string().min(1),
  serviceId: z.string().min(1).optional(),
  status: z.string().min(1),
});

export const ExecutionTraceSchema = z.object({
  build: BuildItemSchema.nullable().optional(),
  deployments: z.array(TraceDeploymentSchema).default([]),
});

const SourceChangeDataSchema = z.object({
  sha: z.string().min(7),
  headline: z.string().default(""),
  body: z.string().default(""),
  url: z.string().optional(),
  pullRequest: z
    .object({
      number: z.number().int().positive(),
      title: z.string().optional(),
      url: z.string().optional(),
    })
    .nullable()
    .optional(),
});
export type SourceChangeData = z.infer<typeof SourceChangeDataSchema>;

export const SourceChangeIntegrationSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("available"), data: SourceChangeDataSchema }),
  z.object({ state: z.literal("unavailable") }),
]);

const LinkMatchSchema = z.object({
  id: z.string().min(1),
  kind: z.string(),
  refId: z.string(),
  agent: z.object({ key: AgentKeySchema }),
});

export const LinksByRefResponseSchema = z.object({
  links: z.array(LinkMatchSchema),
  derivedLinks: z.array(LinkMatchSchema).optional(),
});

export const SweepStaleResponseSchema = z.object({
  sweptCount: z.number().int().nonnegative(),
  sweptKeys: z.array(AgentKeySchema),
});
