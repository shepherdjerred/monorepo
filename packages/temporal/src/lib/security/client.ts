import { z } from "zod/v4";

const SECURITY_TRPC_PREFIX = "/api/security/trpc";
const DEFAULT_TIMEOUT_MS = 20_000;

export type HubSecurityFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type HubSecurityActorInput = {
  readonly key: string;
  readonly kind: "human" | "agent" | "runner" | "system";
  readonly name: string;
};

export const HubSecurityFindingSeveritySchema = z.enum([
  "critical",
  "high",
  "medium",
  "low",
  "info",
]);
export type HubSecurityFindingSeverity = z.infer<
  typeof HubSecurityFindingSeveritySchema
>;

export const HubSecurityFindingStatusSchema = z.enum([
  "open",
  "in_progress",
  "fixed",
  "accepted_risk",
  "false_positive",
]);
export type HubSecurityFindingStatus = z.infer<
  typeof HubSecurityFindingStatusSchema
>;

export const HubSecurityFindingSummarySchema = z.object({
  decisionStale: z.boolean().optional(),
  evidenceKey: z.string().optional(),
  decisions: z
    .array(
      z.object({
        action: z.enum([
          "prioritize",
          "defer",
          "accept",
          "dismiss",
          "reassess",
        ]),
        rationale: z.string(),
        until: z.string().nullable(),
        at: z.string(),
        actor: z.string(),
      }),
    )
    .optional(),
  reassessmentRequested: z.boolean().optional(),
  id: z.string(),
  number: z.number().int().positive(),
  identifier: z.string(),
  projectSlug: z.string(),
  fingerprint: z.string().nullable(),
  title: z.string(),
  severity: HubSecurityFindingSeveritySchema,
  category: z.string(),
  status: HubSecurityFindingStatusSchema,
  commit: z.string().nullable(),
});
export type HubSecurityFindingSummary = z.infer<
  typeof HubSecurityFindingSummarySchema
>;

export const HubSecurityScanSummarySchema = z.object({
  id: z.string(),
  projectSlug: z.string(),
  kind: z.string(),
  title: z.string(),
  commit: z.string().nullable(),
  scope: z.string(),
  summary: z.string(),
});
export type HubSecurityScanSummary = z.infer<
  typeof HubSecurityScanSummarySchema
>;

export const HubSecurityProjectSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
});
export type HubSecurityProjectSummary = z.infer<
  typeof HubSecurityProjectSummarySchema
>;

const TrpcSuccessEnvelopeSchema = z.object({
  result: z.object({
    data: z.unknown(),
  }),
});

const TrpcErrorEnvelopeSchema = z.object({
  error: z.object({
    message: z.string(),
    data: z
      .object({
        code: z.string().optional(),
        httpStatus: z.number().int().optional(),
      })
      .optional(),
  }),
});

export class HubSecurityTrpcError extends Error {
  readonly code: string | undefined;
  readonly httpStatus: number;

  constructor(message: string, httpStatus: number, code?: string) {
    super(message);
    this.name = "HubSecurityTrpcError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

export type CreateHubSecurityClientOptions = {
  readonly baseUrl: string;
  readonly token?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly fetchImpl?: HubSecurityFetch | undefined;
};

export type UpsertHubSecurityProjectInput = {
  readonly actor: HubSecurityActorInput;
  readonly slug: string;
  readonly name: string;
  readonly repoUrl?: string | null;
  readonly defaultBranch?: string;
  readonly description?: string;
};

export type LogHubSecurityScanInput = {
  readonly actor: HubSecurityActorInput;
  readonly projectSlug: string;
  readonly kind: string;
  readonly title: string;
  readonly commit?: string | null;
  readonly scope?: string;
  readonly summary?: string;
  readonly stats?: Readonly<Record<string, unknown>> | null;
  readonly startedAt?: string;
  readonly finishedAt?: string | null;
};

export type ListHubSecurityFindingsInput = {
  readonly includeArchived?: boolean;
  readonly reassessmentRequested?: boolean;
  readonly projectSlug?: string;
  readonly statuses?: readonly HubSecurityFindingStatus[];
  readonly severities?: readonly HubSecurityFindingSeverity[];
  readonly limit?: number;
  readonly offset?: number;
};

export type UpsertHubSecurityFindingInput = {
  readonly evidenceKey?: string;
  readonly actor: HubSecurityActorInput;
  readonly projectSlug: string;
  readonly scanId?: string | null;
  readonly fingerprint?: string | null;
  readonly title: string;
  readonly severity: HubSecurityFindingSeverity;
  readonly category: string;
  readonly description?: string;
  readonly impact?: string;
  readonly status?: HubSecurityFindingStatus;
  readonly commit?: string | null;
  readonly notes?: string;
};

export type UpdateHubSecurityFindingInput = {
  readonly actor: HubSecurityActorInput;
  readonly ref: string;
  readonly status?: HubSecurityFindingStatus;
  readonly commit?: string | null;
  readonly notes?: string;
};

export type HubSecurityClient = {
  readonly upsertProject: (
    input: UpsertHubSecurityProjectInput,
  ) => Promise<HubSecurityProjectSummary>;
  readonly logScan: (
    input: LogHubSecurityScanInput,
  ) => Promise<HubSecurityScanSummary>;
  readonly listFindings: (
    input: ListHubSecurityFindingsInput,
  ) => Promise<HubSecurityFindingSummary[]>;
  readonly upsertFinding: (
    input: UpsertHubSecurityFindingInput,
  ) => Promise<HubSecurityFindingSummary>;
  readonly updateFinding: (
    input: UpdateHubSecurityFindingInput,
  ) => Promise<HubSecurityFindingSummary>;
};

function buildSignal(
  timeoutMs: number,
  outerSignal: AbortSignal | undefined,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return outerSignal === undefined
    ? timeoutSignal
    : AbortSignal.any([outerSignal, timeoutSignal]);
}

async function parseTrpcResponse<T>(
  response: Response,
  schema: z.ZodType<T>,
): Promise<T> {
  const rawText = await response.text();
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new HubSecurityTrpcError(
      `Hub Security HTTP ${String(response.status)}: ${rawText.slice(0, 300)}`,
      response.status,
    );
  }

  const errEnvelope = TrpcErrorEnvelopeSchema.safeParse(parsedJson);
  if (errEnvelope.success) {
    throw new HubSecurityTrpcError(
      errEnvelope.data.error.message,
      errEnvelope.data.error.data?.httpStatus ?? response.status,
      errEnvelope.data.error.data?.code,
    );
  }

  if (!response.ok) {
    throw new HubSecurityTrpcError(
      `Hub Security HTTP ${String(response.status)}: ${rawText.slice(0, 300)}`,
      response.status,
    );
  }

  const okEnvelope = TrpcSuccessEnvelopeSchema.parse(parsedJson);
  return schema.parse(okEnvelope.result.data);
}

function nonEmptyEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  const value = env[key]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

/**
 * Resolves the Hub base URL and optional ingest token from environment.
 */
export function resolveHubSecurityConfig(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): { readonly baseUrl: string; readonly token?: string } | undefined {
  const rawBaseUrl =
    nonEmptyEnv(env, "OPS_DASHBOARD_URL") ??
    nonEmptyEnv(env, "ALERT_DASHBOARD_URL");
  if (rawBaseUrl === undefined) {
    return undefined;
  }
  const token = nonEmptyEnv(env, "OPS_INGEST_TOKEN");
  return {
    baseUrl: rawBaseUrl.replace(/\/+$/u, ""),
    ...(token === undefined ? {} : { token }),
  };
}

/**
 * Typed HTTP/tRPC client for Hub's security module (`/api/security/trpc`).
 * Uses plain JSON over HTTP matching `@shepherdjerred/security/router` without
 * pulling the server package into Temporal's workspace dependencies.
 */
export function createHubSecurityClient(
  options: CreateHubSecurityClientOptions,
): HubSecurityClient {
  const base = options.baseUrl.replace(/\/+$/u, "");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const send: HubSecurityFetch =
    options.fetchImpl ?? ((input, init) => fetch(input, init));

  const authHeaders = (): Record<string, string> =>
    options.token === undefined || options.token === ""
      ? {}
      : { authorization: `Bearer ${options.token}` };

  async function query<T>(
    procedure: string,
    input: unknown,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const encoded = encodeURIComponent(JSON.stringify(input));
    const url = `${base}${SECURITY_TRPC_PREFIX}/${procedure}?input=${encoded}`;
    const response = await send(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        ...authHeaders(),
      },
      signal: buildSignal(timeoutMs, options.signal),
    });
    return parseTrpcResponse(response, schema);
  }

  async function mutate<T>(
    procedure: string,
    input: unknown,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const url = `${base}${SECURITY_TRPC_PREFIX}/${procedure}`;
    const response = await send(url, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        ...authHeaders(),
      },
      body: JSON.stringify(input),
      signal: buildSignal(timeoutMs, options.signal),
    });
    return parseTrpcResponse(response, schema);
  }

  return {
    upsertProject: (input) =>
      mutate("upsertProject", input, HubSecurityProjectSummarySchema),
    logScan: (input) => mutate("logScan", input, HubSecurityScanSummarySchema),
    listFindings: (input) =>
      query("listFindings", input, HubSecurityFindingSummarySchema.array()),
    upsertFinding: (input) =>
      mutate("upsertFinding", input, HubSecurityFindingSummarySchema),
    updateFinding: (input) =>
      mutate("updateFinding", input, HubSecurityFindingSummarySchema),
  };
}
