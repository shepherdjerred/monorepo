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
