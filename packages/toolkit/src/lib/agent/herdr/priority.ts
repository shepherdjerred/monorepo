import type { FetchLike } from "@shepherdjerred/agent-identity/client";
import { z } from "zod";
import {
  resolveAgentsClientConfig,
  type ResolveAgentsClientOptions,
} from "#lib/agent/client-config.ts";

export const PRIORITY_VALUES = ["p0", "p1", "p2", "p3", "p4", "later"] as const;
export const PriorityValueSchema = z.enum(PRIORITY_VALUES);
export type PriorityValue = z.infer<typeof PriorityValueSchema>;

export const PriorityCoreIdSchema = z.string().regex(/^[\w-]{1,128}$/u);
export const PriorityTerminalIdSchema = z.string().regex(/^t[a-z0-9]{1,20}$/u);

export const PriorityStateSchema = z.looseObject({
  coreId: PriorityCoreIdSchema,
  terminalId: PriorityTerminalIdSchema,
  priority: PriorityValueSchema.nullable(),
  ended: z.boolean(),
  revision: z.number().int().nonnegative(),
  updatedAt: z.string().nullable(),
  title: z.string().optional(),
  machineName: z.string().optional(),
});
export type PriorityState = z.infer<typeof PriorityStateSchema>;

const PriorityListEnvelopeSchema = z.looseObject({
  version: z.number().int().optional(),
  priorities: z.array(PriorityStateSchema),
});

const PriorityStateEnvelopeSchema = z.looseObject({
  version: z.number().int().optional(),
  state: PriorityStateSchema,
});

const PriorityErrorEnvelopeSchema = z.looseObject({
  error: z.string().optional(),
});

export type PrioritySetInput = {
  readonly priority: PriorityValue;
  readonly title?: string | undefined;
  readonly machineName?: string | undefined;
  readonly expectedRevision?: number | undefined;
};

export type PriorityClearInput = {
  readonly expectedRevision?: number | undefined;
  readonly ended?: boolean | undefined;
};

export type PriorityMutationResult = {
  readonly applied: boolean;
  readonly state: PriorityState;
};

export type AgentPriorityClientOptions = {
  readonly baseUrl: string;
  readonly token?: string | undefined;
  readonly timeoutMs?: number | null | undefined;
  readonly fetch?: FetchLike | undefined;
};

const DEFAULT_PRIORITY_TIMEOUT_MS = 10_000;

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/u, "");
}

function validateTarget(
  coreId: string,
  terminalId: string,
): { readonly coreId: string; readonly terminalId: string } {
  const core = PriorityCoreIdSchema.safeParse(coreId);
  if (!core.success) {
    throw new Error(
      `Invalid Herdr coreId "${coreId}": expected 1-128 alphanumeric, underscore, or hyphen characters`,
    );
  }
  const terminal = PriorityTerminalIdSchema.safeParse(terminalId);
  if (!terminal.success) {
    throw new Error(
      `Invalid Herdr terminalId "${terminalId}": expected a base36 terminal ID such as t7 or t16w`,
    );
  }
  return { coreId: core.data, terminalId: terminal.data };
}

function errorMessageFromPayload(payload: unknown, fallback: string): string {
  const parsed = PriorityErrorEnvelopeSchema.safeParse(payload);
  return parsed.success && parsed.data.error !== undefined
    ? parsed.data.error
    : fallback;
}

/**
 * REST client for `packages/agents` `/v1/priorities` endpoints.
 */
export class AgentPriorityClient {
  readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly timeoutMs: number | null;
  private readonly doFetch: FetchLike;

  constructor(options: AgentPriorityClientOptions) {
    this.baseUrl = trimTrailingSlash(options.baseUrl);
    const trimmedToken = options.token?.trim();
    this.token =
      trimmedToken !== undefined && trimmedToken.length > 0
        ? trimmedToken
        : undefined;
    this.timeoutMs =
      options.timeoutMs === undefined
        ? DEFAULT_PRIORITY_TIMEOUT_MS
        : options.timeoutMs;
    this.doFetch =
      options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  async list(): Promise<PriorityState[]> {
    const response = await this.request("GET", "/v1/priorities");
    const parsed = PriorityListEnvelopeSchema.safeParse(response.body);
    if (!parsed.success) {
      throw new Error(
        `Invalid response from GET /v1/priorities: ${parsed.error.message}`,
      );
    }
    return parsed.data.priorities;
  }

  async get(coreId: string, terminalId: string): Promise<PriorityState> {
    const target = validateTarget(coreId, terminalId);
    const route = `/v1/priorities/${encodeURIComponent(target.coreId)}/${encodeURIComponent(target.terminalId)}`;
    const response = await this.request("GET", route);
    return this.parseStateResponse("GET", route, response.body);
  }

  async set(
    coreId: string,
    terminalId: string,
    input: PrioritySetInput,
  ): Promise<PriorityMutationResult> {
    const target = validateTarget(coreId, terminalId);
    const body: Record<string, unknown> = { priority: input.priority };
    if (input.title !== undefined) body["title"] = input.title;
    if (input.machineName !== undefined)
      body["machineName"] = input.machineName;
    if (input.expectedRevision !== undefined) {
      body["expectedRevision"] = input.expectedRevision;
    }
    const route = `/v1/priorities/${encodeURIComponent(target.coreId)}/${encodeURIComponent(target.terminalId)}`;
    const response = await this.request("PUT", route, {
      body,
      allowConflict: true,
    });
    return {
      applied: response.status !== 409,
      state: this.parseStateResponse("PUT", route, response.body),
    };
  }

  async clear(
    coreId: string,
    terminalId: string,
    input: PriorityClearInput = {},
  ): Promise<PriorityMutationResult> {
    const target = validateTarget(coreId, terminalId);
    const body: Record<string, unknown> = {};
    if (input.expectedRevision !== undefined) {
      body["expectedRevision"] = input.expectedRevision;
    }
    if (input.ended !== undefined) body["ended"] = input.ended;
    const route = `/v1/priorities/${encodeURIComponent(target.coreId)}/${encodeURIComponent(target.terminalId)}`;
    const response = await this.request("DELETE", route, {
      body: Object.keys(body).length === 0 ? undefined : body,
      allowConflict: true,
    });
    return {
      applied: response.status !== 409,
      state: this.parseStateResponse("DELETE", route, response.body),
    };
  }

  private parseStateResponse(
    method: string,
    route: string,
    body: unknown,
  ): PriorityState {
    const parsed = PriorityStateEnvelopeSchema.safeParse(body);
    if (!parsed.success) {
      throw new Error(
        `Invalid response from ${method} ${route}: ${parsed.error.message}`,
      );
    }
    return parsed.data.state;
  }

  private async request(
    method: "GET" | "PUT" | "DELETE",
    route: string,
    options: {
      readonly body?: Record<string, unknown> | undefined;
      readonly allowConflict?: boolean | undefined;
    } = {},
  ): Promise<{ readonly status: number; readonly body: unknown }> {
    const headers = new Headers({ Accept: "application/json" });
    if (this.token !== undefined) {
      headers.set("Authorization", `Bearer ${this.token}`);
    }
    const hasBody = options.body !== undefined;
    if (hasBody) headers.set("Content-Type", "application/json");
    const signal =
      this.timeoutMs !== null && this.timeoutMs > 0
        ? AbortSignal.timeout(this.timeoutMs)
        : undefined;
    const response = await this.doFetch(`${this.baseUrl}${route}`, {
      method,
      headers,
      ...(hasBody ? { body: JSON.stringify(options.body) } : {}),
      ...(signal === undefined ? {} : { signal }),
    });
    const text = await response.text();
    let payload: unknown;
    try {
      payload = text.length === 0 ? undefined : JSON.parse(text);
    } catch {
      payload = undefined;
    }
    if (
      response.ok ||
      (options.allowConflict === true && response.status === 409)
    ) {
      return { status: response.status, body: payload };
    }
    const detail = errorMessageFromPayload(
      payload,
      response.statusText || `HTTP ${String(response.status)}`,
    );
    const hint =
      response.status === 401
        ? " (ensure AGENTS_DEVICE_TOKEN is configured)"
        : "";
    throw new Error(
      `Priority API ${method} ${route} failed (${String(response.status)}): ${detail}${hint}`,
    );
  }
}

export async function createAgentPriorityClient(
  options: ResolveAgentsClientOptions = {},
): Promise<AgentPriorityClient> {
  const resolved = await resolveAgentsClientConfig(options);
  return new AgentPriorityClient({
    baseUrl: resolved.baseUrl,
    token: resolved.token,
    timeoutMs: options.timeoutMs,
    fetch: options.fetch,
  });
}
