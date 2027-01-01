import {
  encodeAgentIdentityHeader,
  type AgentEnvelope,
} from "@shepherdjerred/agent-identity/schema";
import { z } from "zod";
import type {
  ExtensionSettings,
  IssueKind,
  TrackerBootstrapCache,
  Urgency,
} from "#domain/schemas.ts";
import { TrackerLabelSchema, TrackerProjectSchema } from "#domain/schemas.ts";

const CLIENT_REQUEST_ID_HEADER = "x-tracker-request-id";
const TRACKER_ACTOR_HEADER = "X-Tracker-Actor";

export type TrackerErrorKind = "unreachable" | "http" | "validation";

export class TrackerApiError extends Error {
  readonly kind: TrackerErrorKind;
  readonly status?: number;

  constructor(
    kind: TrackerErrorKind,
    message: string,
    options?: { readonly status?: number; readonly cause?: unknown },
  ) {
    super(
      message,
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "TrackerApiError";
    this.kind = kind;
    if (options?.status !== undefined) {
      this.status = options.status;
    }
  }
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const TrpcErrorEnvelopeSchema = z.object({
  error: z.object({
    message: z.string(),
  }),
});

const BootstrapResponseSchema = z.object({
  result: z.object({
    data: z.object({
      teams: z.array(
        z.object({
          id: z.string(),
          key: z.string(),
          name: z.string(),
        }),
      ),
      projects: z.array(TrackerProjectSchema),
      labels: z.array(TrackerLabelSchema),
    }),
  }),
});

const UploadedAttachmentSchema = z.object({
  id: z.string().min(1),
  filename: z.string().min(1),
  url: z.string().min(1),
  contentType: z.string().optional(),
  sizeBytes: z.number().int().nonnegative().optional(),
});
export type UploadedAttachment = z.infer<typeof UploadedAttachmentSchema>;

const CreatedIssueResponseSchema = z.object({
  result: z.object({
    data: z.object({
      id: z.string().min(1),
      identifier: z.string().min(1),
      title: z.string(),
    }),
  }),
});
export type CreatedIssue = z.infer<
  typeof CreatedIssueResponseSchema
>["result"]["data"];

export function normalizeTrackerBaseUrl(raw: string): string {
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new TrackerApiError(
      "validation",
      "Tracker URL must use http:// or https://",
    );
  }
  return parsed.toString().replace(/\/+$/u, "");
}

export function buildTrackerActor(
  settings: Pick<ExtensionSettings, "actorKey" | "actorName">,
  extensionVersion: string,
): AgentEnvelope {
  const kind = settings.actorKey.startsWith("human:") ? "human" : "agent";
  return {
    key: settings.actorKey,
    kind,
    name: settings.actorName,
    metadata: {
      harness: "browser-feedback",
      harnessVersion: extensionVersion,
    },
  };
}

async function safeFetch(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new TrackerApiError(
      "unreachable",
      `Tracker unreachable (${detail}). Check Tailscale connection.`,
      { cause: error },
    );
  }
}

const SimpleErrorEnvelopeSchema = z.object({
  error: z.string(),
});

async function readErrorMessage(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  if (text.length === 0) {
    return `HTTP ${String(response.status)} ${response.statusText}`.trim();
  }
  try {
    const parsedJson: unknown = JSON.parse(text);
    const trpcErr = TrpcErrorEnvelopeSchema.safeParse(parsedJson);
    if (trpcErr.success) {
      return trpcErr.data.error.message;
    }
    const simpleErr = SimpleErrorEnvelopeSchema.safeParse(parsedJson);
    if (simpleErr.success) {
      return simpleErr.data.error;
    }
  } catch (error: unknown) {
    console.warn("[browser-feedback] non-JSON error body:", error);
  }
  return `HTTP ${String(response.status)}: ${text.slice(0, 200)}`;
}

export async function fetchTrackerBootstrap(
  baseUrl: string,
  options?: { readonly fetch?: FetchLike; readonly timeoutMs?: number },
): Promise<TrackerBootstrapCache> {
  const cleanUrl = normalizeTrackerBaseUrl(baseUrl);
  const fetchImpl = options?.fetch ?? globalThis.fetch.bind(globalThis);
  const response = await safeFetch(
    fetchImpl,
    `${cleanUrl}/trpc/meta.bootstrap`,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        [CLIENT_REQUEST_ID_HEADER]: crypto.randomUUID(),
      },
      signal: AbortSignal.timeout(options?.timeoutMs ?? 8000),
    },
  );
  if (!response.ok) {
    throw new TrackerApiError("http", await readErrorMessage(response), {
      status: response.status,
    });
  }
  let raw: unknown;
  try {
    raw = await response.json();
  } catch (error: unknown) {
    throw new TrackerApiError("validation", "Tracker returned malformed JSON", {
      cause: error,
    });
  }
  const parsed = BootstrapResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new TrackerApiError(
      "validation",
      "Tracker bootstrap response did not match expected schema",
    );
  }
  const activeProjects = parsed.data.result.data.projects.filter(
    (project) =>
      project.archivedAt === null || project.archivedAt === undefined,
  );
  return {
    fetchedAt: new Date().toISOString(),
    trackerUrl: cleanUrl,
    projects: activeProjects,
    labels: parsed.data.result.data.labels,
  };
}

export async function uploadTrackerAttachment(options: {
  readonly baseUrl: string;
  readonly blob: Blob;
  readonly filename: string;
  readonly actor: AgentEnvelope;
  readonly requestId?: string;
  readonly fetch?: FetchLike;
  readonly timeoutMs?: number;
}): Promise<UploadedAttachment> {
  const cleanUrl = normalizeTrackerBaseUrl(options.baseUrl);
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const form = new FormData();
  form.set("file", options.blob, options.filename);
  const actorHeader = encodeAgentIdentityHeader(options.actor);
  const response = await safeFetch(fetchImpl, `${cleanUrl}/api/attachments`, {
    method: "POST",
    body: form,
    headers: {
      [TRACKER_ACTOR_HEADER]: actorHeader,
      [CLIENT_REQUEST_ID_HEADER]: options.requestId ?? crypto.randomUUID(),
    },
    signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
  });
  if (!response.ok) {
    throw new TrackerApiError(
      "http",
      `Attachment upload failed: ${await readErrorMessage(response)}`,
      { status: response.status },
    );
  }
  let raw: unknown;
  try {
    raw = await response.json();
  } catch (error: unknown) {
    throw new TrackerApiError(
      "validation",
      "Attachment upload returned invalid JSON",
      { cause: error },
    );
  }
  const parsed = UploadedAttachmentSchema.safeParse(raw);
  if (!parsed.success) {
    throw new TrackerApiError(
      "validation",
      "Attachment upload response did not match expected schema",
    );
  }
  return parsed.data;
}

export type CreateTrackerIssueInput = {
  readonly baseUrl: string;
  readonly actor: AgentEnvelope;
  readonly teamKey: string;
  readonly title: string;
  readonly description: string;
  readonly kind: IssueKind;
  readonly urgency: Urgency | null;
  readonly projectSlug: string | null;
  readonly labels: readonly string[];
  readonly attachmentIds: readonly string[];
  readonly requestId?: string;
  readonly fetch?: FetchLike;
  readonly timeoutMs?: number;
};

export async function createTrackerIssue(
  input: CreateTrackerIssueInput,
): Promise<CreatedIssue> {
  const cleanUrl = normalizeTrackerBaseUrl(input.baseUrl);
  const fetchImpl = input.fetch ?? globalThis.fetch.bind(globalThis);
  const body = {
    actor: input.actor,
    teamKey: input.teamKey,
    title: input.title,
    description: input.description,
    stateType: "triage",
    kind: input.kind,
    ...(input.urgency === null ? {} : { urgency: input.urgency }),
    ...(input.projectSlug === null ? {} : { projectSlug: input.projectSlug }),
    labels: [...input.labels],
    attachmentIds: [...input.attachmentIds],
  };

  const response = await safeFetch(
    fetchImpl,
    `${cleanUrl}/trpc/issues.create`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        [CLIENT_REQUEST_ID_HEADER]: input.requestId ?? crypto.randomUUID(),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(input.timeoutMs ?? 20_000),
    },
  );
  if (!response.ok) {
    throw new TrackerApiError(
      "http",
      `Issue creation failed: ${await readErrorMessage(response)}`,
      { status: response.status },
    );
  }
  let raw: unknown;
  try {
    raw = await response.json();
  } catch (error: unknown) {
    throw new TrackerApiError(
      "validation",
      "Issue creation returned invalid JSON",
      { cause: error },
    );
  }
  const parsed = CreatedIssueResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new TrackerApiError(
      "validation",
      "Issue creation response did not match expected schema",
    );
  }
  return parsed.data.result.data;
}
