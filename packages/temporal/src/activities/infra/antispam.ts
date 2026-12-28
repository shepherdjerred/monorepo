import { z } from "zod";

const DEFAULT_ANTISPAM_URL = "http://antispam.antispam.svc.cluster.local:7470";

export const AntispamInternalResponseSchema = z.looseObject({
  status: z.string().optional(),
});
export type AntispamInternalResponse = z.infer<
  typeof AntispamInternalResponseSchema
>;

export type AntispamBackfillInput = {
  readonly accountId?: string | undefined;
  readonly limit?: number | undefined;
  readonly mailbox?: string | undefined;
};
export type AntispamShadowBackfillInput = AntispamBackfillInput;

export type AntispamActivities = {
  runAntispamReconcile: () => Promise<AntispamInternalResponse>;
  runAntispamMaintenance: () => Promise<AntispamInternalResponse>;
  runAntispamShadowBackfill: (
    input?: AntispamBackfillInput,
  ) => Promise<AntispamInternalResponse>;
};

export type AntispamHttpFetcher = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type AntispamActivityDeps = {
  readonly baseUrl?: string | undefined;
  readonly fetchImpl?: AntispamHttpFetcher | undefined;
};

function resolveAntispamBaseUrl(override?: string): string {
  const raw = override ?? Bun.env["ANTISPAM_URL"] ?? DEFAULT_ANTISPAM_URL;
  return raw.endsWith("/") ? raw.slice(0, -1) : raw;
}

async function postAntispamInternal(
  path: "/internal/reconcile" | "/internal/maintenance" | "/internal/backfill",
  payload: Record<string, unknown>,
  deps: AntispamActivityDeps = {},
): Promise<AntispamInternalResponse> {
  const fetchImpl: AntispamHttpFetcher = deps.fetchImpl ?? fetch;
  const baseUrl = resolveAntispamBaseUrl(deps.baseUrl);
  const url = `${baseUrl}${path}`;
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) {
    const text = await response.text();
    const body = text.slice(0, 200);
    throw new Error(
      `antispam ${path} returned HTTP ${String(response.status)}: ${body}`,
    );
  }
  const text = await response.text();
  if (text.trim() === "") {
    return { status: "ok" };
  }
  return AntispamInternalResponseSchema.parse(JSON.parse(text));
}

export function runAntispamReconcileWithDeps(
  deps: AntispamActivityDeps = {},
): Promise<AntispamInternalResponse> {
  return postAntispamInternal("/internal/reconcile", {}, deps);
}

export function runAntispamMaintenanceWithDeps(
  deps: AntispamActivityDeps = {},
): Promise<AntispamInternalResponse> {
  return postAntispamInternal("/internal/maintenance", {}, deps);
}

export function runAntispamShadowBackfillWithDeps(
  input: AntispamBackfillInput = {},
  deps: AntispamActivityDeps = {},
): Promise<AntispamInternalResponse> {
  const accountId = input.accountId ?? input.mailbox;
  const payload: Record<string, unknown> = {
    ...(accountId === undefined ? {} : { accountId }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
  };
  return postAntispamInternal("/internal/backfill", payload, deps);
}

export const antispamActivities: AntispamActivities = {
  runAntispamReconcile: () => runAntispamReconcileWithDeps(),
  runAntispamMaintenance: () => runAntispamMaintenanceWithDeps(),
  runAntispamShadowBackfill: (input?: AntispamBackfillInput) =>
    runAntispamShadowBackfillWithDeps(input),
};
