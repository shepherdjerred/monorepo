import type { HubToolkitRouter } from "#lib/hub/trpc-contract.ts";
import type { FreshSnapshot } from "@shepherdjerred/ops-model/assemble.ts";
import { SnapshotResponseSchema } from "@shepherdjerred/ops-model/snapshot.ts";
import {
  createTRPCClient,
  routerType,
  httpLink,
  TRPCClientError,
} from "@trpc/client";
import { z } from "zod";

/**
 * Client for Hub's ops snapshot tRPC API. The snapshot is the single
 * operational read model; toolkit renders it and never recomputes severity.
 */

export class OpsSnapshotError extends Error {
  override readonly name = "OpsSnapshotError";
}

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_ERROR_BODY_CHARS = 500;
const TrpcHttpMetaSchema = z.object({
  response: z.object({ status: z.number() }).optional(),
});

export function opsSnapshotUrl(baseUrl: string): string {
  const url = new URL("/trpc/ops.snapshot", baseUrl);
  return url.toString();
}

function opsTrpcEndpoint(baseUrl: string): string {
  return new URL("/trpc", baseUrl).toString();
}

type OpsHttpCapture = {
  status: number | undefined;
  body: string;
};

function createOpsSnapshotClient(
  baseUrl: string,
  url: string,
  capture: OpsHttpCapture,
) {
  return createTRPCClient({
    router: routerType<HubToolkitRouter>(),
    links: [
      httpLink({
        url: opsTrpcEndpoint(baseUrl),
        fetch: async (target: string | URL | Request, init) => {
          let response: Response;
          try {
            response = await fetch(target, {
              ...init,
              signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
          } catch (error: unknown) {
            const message =
              error instanceof Error ? error.message : String(error);
            throw new OpsSnapshotError(
              `Could not reach Hub at ${url}: ${message}`,
              { cause: error },
            );
          }
          capture.status = response.status;
          capture.body = await response.text();
          return {
            status: response.status,
            ok: response.ok,
            headers: response.headers,
            text: () => Promise.resolve(capture.body),
            json: (): Promise<unknown> => {
              try {
                return Promise.resolve(JSON.parse(capture.body));
              } catch (error: unknown) {
                throw new OpsSnapshotError(
                  response.ok
                    ? `Hub returned non-JSON from ${url}`
                    : `Hub returned HTTP ${String(response.status)} for ${url}: ${capture.body.slice(0, MAX_ERROR_BODY_CHARS)}`,
                  { cause: error },
                );
              }
            },
            body: null,
          };
        },
      }),
    ],
  });
}

function toOpsSnapshotError(
  error: unknown,
  url: string,
  capture: OpsHttpCapture,
): OpsSnapshotError {
  if (error instanceof OpsSnapshotError) return error;
  if (error instanceof TRPCClientError) {
    if (error.cause instanceof OpsSnapshotError) return error.cause;
    const metaStatus = TrpcHttpMetaSchema.safeParse(error.meta).data?.response
      ?.status;
    const status = capture.status ?? metaStatus;
    if (status !== undefined && status !== 200) {
      const detail =
        error.message.trim().length > 0
          ? error.message
          : capture.body.slice(0, MAX_ERROR_BODY_CHARS);
      return new OpsSnapshotError(
        `Hub returned HTTP ${String(status)} for ${url}: ${detail}`,
        { cause: error },
      );
    }
    return new OpsSnapshotError(
      `Could not reach Hub at ${url}: ${error.message}`,
      { cause: error },
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return new OpsSnapshotError(`Could not reach Hub at ${url}: ${message}`, {
    cause: error,
  });
}

export async function fetchOpsSnapshot(
  baseUrl: string,
): Promise<FreshSnapshot> {
  const url = opsSnapshotUrl(baseUrl);
  const capture: OpsHttpCapture = { status: undefined, body: "" };
  const client = createOpsSnapshotClient(baseUrl, url, capture);

  let raw: unknown;
  try {
    raw = await client.ops.snapshot.query();
  } catch (error: unknown) {
    throw toOpsSnapshotError(error, url, capture);
  }

  const parsed = SnapshotResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new OpsSnapshotError(
      `Ops snapshot response from ${url} does not match the ops-model contract:\n${z.prettifyError(parsed.error)}`,
    );
  }
  const snapshot = parsed.data;
  return {
    schemaVersion: snapshot.schemaVersion,
    generatedAt: snapshot.generatedAt,
    severity: snapshot.severity,
    summary: snapshot.summary,
    sources: snapshot.sources,
    sections: snapshot.sections,
    stale: snapshot.stale,
    ageMs: snapshot.ageMs,
  };
}
