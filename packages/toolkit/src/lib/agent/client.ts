import {
  AgentsRegistryClient,
  AgentsRegistryError,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_TRPC_PATH,
  executeTrpcCall,
  type AgentsRegistryCallOptions,
  type AgentsRegistryClientOptions,
  type FetchLike,
} from "@shepherdjerred/agent-identity/client";
import type {
  AgentWorktreeRemovedInput,
  AgentWorktreeReport,
} from "@shepherdjerred/agent-identity/schema";
import type { z } from "zod";
import {
  resolveCredentialValues,
  type CredentialDeps,
} from "#lib/credentials.ts";
import {
  loadToolkitConfig,
  type ToolkitConfigOptions,
} from "#lib/toolkit-config.ts";
import {
  AgentByKeyInputSchema,
  AgentPlanContentInputSchema,
  AgentPlanContentOutputSchema,
  AgentPlanSchema,
  AgentProfileSchema,
  AgentRecordSchema,
  AgentTranscriptInputSchema,
  AgentTranscriptOutputSchema,
  AgentWorktreeSchema,
  DiscoverAgentsInputSchema,
  DiscoverAgentsOutputSchema,
  EndAgentInputSchema,
  HeartbeatBatchInputSchema,
  HeartbeatBatchOutputSchema,
  LinksByRefInputSchema,
  LinksByRefOutputSchema,
  ListAgentsInputSchema,
  ListAgentsOutputSchema,
  ListPlansInputSchema,
  ListPlansOutputSchema,
  ListWorktreesInputSchema,
  ListWorktreesOutputSchema,
  MarkWorktreeRemovedOutputSchema,
  RegisterAgentExpandedInputSchema,
  RegisterAgentOutputSchema,
  ResolveTargetInputSchema,
  ResolveTargetOutputSchema,
  UpsertAgentLinksExpandedInputSchema,
  UpsertAgentLinksOutputSchema,
  UpsertPlanInputSchema,
  type AgentByKeyInput,
  type AgentPlan,
  type AgentPlanContentInput,
  type AgentPlanContentOutput,
  type AgentProfile,
  type AgentRecord,
  type AgentTranscriptInput,
  type AgentTranscriptOutput,
  type AgentWorktree,
  type DiscoverAgentsInput,
  type DiscoverAgentsOutput,
  type EndAgentInput,
  type HeartbeatBatchInput,
  type HeartbeatBatchOutput,
  type LinksByRefInput,
  type LinksByRefOutput,
  type ListAgentsInput,
  type ListAgentsOutput,
  type ListPlansInput,
  type ListPlansOutput,
  type ListWorktreesInput,
  type ListWorktreesOutput,
  type MarkWorktreeRemovedOutput,
  type RegisterAgentExpandedInput,
  type RegisterAgentOutput,
  type ResolveTargetInput,
  type ResolveTargetOutput,
  type UpsertAgentLinksExpandedInput,
  type UpsertAgentLinksOutput,
  type UpsertPlanInput,
} from "@shepherdjerred/agent-identity/registry-contract";

export const DEFAULT_AGENTS_API_URL = "https://agents.tailnet-1a49.ts.net";

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

type ProcedureCallSpec<TInput, TOutput> = {
  readonly method: "GET" | "POST";
  readonly procedure: string;
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema: z.ZodType<TOutput>;
  readonly rawInput: unknown;
  readonly options?: AgentsRegistryCallOptions | undefined;
};

/**
 * Full tRPC client for `packages/agents`. Wraps `@shepherdjerred/agent-identity/client`
 * for core registry mutations and adds typed query/mutation methods for every
 * `packages/agents` procedure.
 */
export class AgentsClient {
  readonly registry: AgentsRegistryClient;
  readonly baseUrl: string;
  readonly trpcPath: string;
  private readonly token: string | undefined;
  private readonly defaultTimeoutMs: number | null;
  private readonly doFetch: FetchLike;

  constructor(options: AgentsRegistryClientOptions) {
    this.registry = new AgentsRegistryClient({ ...options, bestEffort: false });
    this.baseUrl = this.registry.baseUrl;
    this.trpcPath = this.registry.trpcPath;
    this.token = nonEmpty(options.token);
    this.defaultTimeoutMs =
      options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs;
    this.doFetch =
      options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  async register(
    input: RegisterAgentExpandedInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RegisterAgentOutput> {
    const hasExtended =
      input.links?.some(
        (link) => link.status !== undefined || link.viaLinkId !== undefined,
      ) === true;
    if (!hasExtended && input.createOnly === undefined) {
      const data = await this.registry.registerAgent(input, {
        ...options,
        bestEffort: false,
      });
      return this.parseOutput(
        "agents.register",
        data,
        RegisterAgentOutputSchema,
      );
    }
    return this.call({
      method: "POST",
      procedure: "agents.register",
      inputSchema: RegisterAgentExpandedInputSchema,
      outputSchema: RegisterAgentOutputSchema,
      rawInput: input,
      options,
    });
  }

  heartbeatBatch(
    input: HeartbeatBatchInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<HeartbeatBatchOutput> {
    return this.call({
      method: "POST",
      procedure: "agents.heartbeatBatch",
      inputSchema: HeartbeatBatchInputSchema,
      outputSchema: HeartbeatBatchOutputSchema,
      rawInput: input,
      options,
    });
  }

  end(
    input: EndAgentInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<AgentRecord> {
    return this.call({
      method: "POST",
      procedure: "agents.end",
      inputSchema: EndAgentInputSchema,
      outputSchema: AgentRecordSchema,
      rawInput: input,
      options,
    });
  }

  list(
    input?: ListAgentsInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<ListAgentsOutput> {
    return this.call({
      method: "GET",
      procedure: "agents.list",
      inputSchema: ListAgentsInputSchema.optional(),
      outputSchema: ListAgentsOutputSchema,
      rawInput: input,
      options,
    });
  }

  discover(
    input: DiscoverAgentsInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<DiscoverAgentsOutput> {
    return this.call({
      method: "GET",
      procedure: "agents.discover",
      inputSchema: DiscoverAgentsInputSchema,
      outputSchema: DiscoverAgentsOutputSchema,
      rawInput: input,
      options,
    });
  }

  byKey(
    input: AgentByKeyInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<AgentProfile> {
    return this.call({
      method: "GET",
      procedure: "agents.byKey",
      inputSchema: AgentByKeyInputSchema,
      outputSchema: AgentProfileSchema,
      rawInput: input,
      options,
    });
  }

  resolveTarget(
    input: ResolveTargetInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<ResolveTargetOutput> {
    return this.call({
      method: "GET",
      procedure: "agents.resolveTarget",
      inputSchema: ResolveTargetInputSchema,
      outputSchema: ResolveTargetOutputSchema,
      rawInput: input,
      options,
    });
  }

  transcript(
    input: AgentTranscriptInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<AgentTranscriptOutput> {
    return this.call({
      method: "GET",
      procedure: "agents.transcript",
      inputSchema: AgentTranscriptInputSchema,
      outputSchema: AgentTranscriptOutputSchema,
      rawInput: input,
      options,
    });
  }

  planContent(
    input: AgentPlanContentInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<AgentPlanContentOutput> {
    return this.call({
      method: "GET",
      procedure: "agents.planContent",
      inputSchema: AgentPlanContentInputSchema,
      outputSchema: AgentPlanContentOutputSchema,
      rawInput: input,
      options,
    });
  }

  async upsertLinks(
    input: UpsertAgentLinksExpandedInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<UpsertAgentLinksOutput> {
    const hasExtended = input.links.some(
      (link) => link.status !== undefined || link.viaLinkId !== undefined,
    );
    if (!hasExtended) {
      const data = await this.registry.upsertLinks(input, {
        ...options,
        bestEffort: false,
      });
      return this.parseOutput(
        "agents.upsertLinks",
        data,
        UpsertAgentLinksOutputSchema,
      );
    }
    return this.call({
      method: "POST",
      procedure: "agents.upsertLinks",
      inputSchema: UpsertAgentLinksExpandedInputSchema,
      outputSchema: UpsertAgentLinksOutputSchema,
      rawInput: input,
      options,
    });
  }

  linksByRef(
    input: LinksByRefInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<LinksByRefOutput> {
    return this.call({
      method: "GET",
      procedure: "links.byRef",
      inputSchema: LinksByRefInputSchema,
      outputSchema: LinksByRefOutputSchema,
      rawInput: input,
      options,
    });
  }

  async reportWorktree(
    input: AgentWorktreeReport,
    options?: AgentsRegistryCallOptions,
  ): Promise<AgentWorktree> {
    const data = await this.registry.reportWorktree(input, {
      ...options,
      bestEffort: false,
    });
    return this.parseOutput("worktrees.report", data, AgentWorktreeSchema);
  }

  async markWorktreeRemoved(
    input: AgentWorktreeRemovedInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<MarkWorktreeRemovedOutput> {
    const data = await this.registry.markWorktreeRemoved(input, {
      ...options,
      bestEffort: false,
    });
    return this.parseOutput(
      "worktrees.markRemoved",
      data,
      MarkWorktreeRemovedOutputSchema,
    );
  }

  listWorktrees(
    input?: ListWorktreesInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<ListWorktreesOutput> {
    return this.call({
      method: "GET",
      procedure: "worktrees.list",
      inputSchema: ListWorktreesInputSchema.optional(),
      outputSchema: ListWorktreesOutputSchema,
      rawInput: input,
      options,
    });
  }

  upsertPlan(
    input: UpsertPlanInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<AgentPlan> {
    return this.call({
      method: "POST",
      procedure: "plans.upsert",
      inputSchema: UpsertPlanInputSchema,
      outputSchema: AgentPlanSchema,
      rawInput: input,
      options,
    });
  }

  listPlans(
    input?: ListPlansInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<ListPlansOutput> {
    return this.call({
      method: "GET",
      procedure: "plans.list",
      inputSchema: ListPlansInputSchema.optional(),
      outputSchema: ListPlansOutputSchema,
      rawInput: input,
      options,
    });
  }

  private procedureUrl(procedure: string): string {
    return `${this.baseUrl}${this.trpcPath || DEFAULT_TRPC_PATH}/${procedure}`;
  }

  private parseOutput<T>(
    procedure: string,
    data: unknown,
    schema: z.ZodType<T>,
  ): T {
    const parsed = schema.safeParse(data);
    if (!parsed.success) {
      throw new AgentsRegistryError(
        "invalid_response",
        `Invalid response payload from ${procedure}: ${parsed.error.message}`,
        { procedure, url: this.procedureUrl(procedure), cause: parsed.error },
      );
    }
    return parsed.data;
  }

  private call<TInput, TOutput>(
    spec: ProcedureCallSpec<TInput, TOutput>,
  ): Promise<TOutput> {
    return executeTrpcCall({
      doFetch: this.doFetch,
      baseProcedureUrl: this.procedureUrl(spec.procedure),
      method: spec.method,
      procedure: spec.procedure,
      token: this.token,
      timeoutMs:
        spec.options?.timeoutMs === undefined
          ? this.defaultTimeoutMs
          : spec.options.timeoutMs,
      signal: spec.options?.signal,
      identity: spec.options?.identity,
      inputSchema: spec.inputSchema,
      outputSchema: spec.outputSchema,
      rawInput: spec.rawInput,
    });
  }
}

export type ResolveAgentsClientOptions = ToolkitConfigOptions & {
  readonly baseUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly timeoutMs?: number | null | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly resolveBrokerToken?: boolean | undefined;
  readonly credentialDeps?: CredentialDeps | undefined;
};

export async function resolveAgentsClientConfig(
  options: ResolveAgentsClientOptions = {},
): Promise<{ readonly baseUrl: string; readonly token: string | undefined }> {
  const env = options.environment ?? Bun.env;
  const config = await loadToolkitConfig(options);
  const baseUrl =
    nonEmpty(options.baseUrl) ??
    nonEmpty(env["AGENTS_API_URL"]) ??
    (await config.value("agentsApiUrl"));

  let token =
    nonEmpty(options.token) ??
    nonEmpty(env["AGENTS_DEVICE_TOKEN"]) ??
    nonEmpty(env["BRIM_DEVICE_TOKEN"]);

  if (token === undefined && options.resolveBrokerToken !== false) {
    for (const name of ["AGENTS_DEVICE_TOKEN", "BRIM_DEVICE_TOKEN"] as const) {
      try {
        const resolved = await resolveCredentialValues(
          [name],
          options.credentialDeps,
        );
        const candidate = nonEmpty(resolved[name]);
        if (candidate !== undefined) {
          token = candidate;
          break;
        }
      } catch {
        // Optional credential: tailnet human sessions authenticate via Tailscale headers.
      }
    }
  }
  return { baseUrl, token };
}

export async function createAgentsClient(
  options: ResolveAgentsClientOptions = {},
): Promise<AgentsClient> {
  const resolved = await resolveAgentsClientConfig(options);
  return new AgentsClient({
    baseUrl: resolved.baseUrl,
    token: resolved.token,
    timeoutMs: options.timeoutMs,
    fetch: options.fetch,
  });
}
