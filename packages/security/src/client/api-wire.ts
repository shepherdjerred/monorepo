/**
 * Low-level HTTP/tRPC wire transport for `@shepherdjerred/security` browser queries
 * and mutations.
 */
import { z } from "zod";
import { SECURITY_API_PREFIX } from "#shared/contract.ts";

const TRPC_PATH = `${SECURITY_API_PREFIX}/trpc`;

const WireEnvelopeSchema = z.union([
  z.object({ result: z.object({ data: z.unknown() }) }),
  z.object({
    error: z.object({
      message: z.string(),
      data: z.looseObject({ code: z.string() }),
    }),
  }),
]);

export class SecurityApiError extends Error {
  override readonly name = "SecurityApiError";

  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function requestTrpc<S extends z.ZodType>(params: {
  readonly method: "GET" | "POST";
  readonly procedure: string;
  readonly payload?: unknown;
  readonly output: S;
  readonly signal?: AbortSignal;
}): Promise<z.output<S>> {
  const baseUrl = `${TRPC_PATH}/${params.procedure}`;
  const isPost = params.method === "POST";
  const url =
    !isPost && params.payload !== undefined
      ? `${baseUrl}?${new URLSearchParams({ input: JSON.stringify(params.payload) }).toString()}`
      : baseUrl;
  const headers: Record<string, string> = isPost
    ? { accept: "application/json", "content-type": "application/json" }
    : { accept: "application/json" };
  const response = await fetch(url, {
    method: params.method,
    headers,
    ...(isPost ? { body: JSON.stringify(params.payload) } : {}),
    ...(params.signal === undefined ? {} : { signal: params.signal }),
  });
  const envelope = WireEnvelopeSchema.parse(await response.json());
  if (response.ok && "result" in envelope) {
    return params.output.parse(envelope.result.data);
  }
  if ("error" in envelope) {
    throw new SecurityApiError(
      envelope.error.message,
      envelope.error.data.code,
      response.status,
    );
  }
  throw new SecurityApiError(
    `Unexpected tRPC status ${String(response.status)}`,
    "INTERNAL_SERVER_ERROR",
    response.status,
  );
}
