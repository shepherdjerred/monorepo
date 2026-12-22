import {
  AgentsRegistryClient,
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
import * as OC from "@shepherdjerred/agent-identity/ownership-contract";
import * as RC from "@shepherdjerred/agent-identity/registry-contract";
import {
  createWakeupClientMethods,
  parseAgentsClientOutput,
} from "./daemon/wakeups-client.ts";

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

type ProcedureDef<TInput, TOutput> = {
  readonly method: "GET" | "POST";
  readonly procedure: string;
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema: z.ZodType<TOutput>;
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
    input: RC.RegisterAgentExpandedInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.RegisterAgentOutput> {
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
        RC.RegisterAgentOutputSchema,
      );
    }
    return this.invoke(
      {
        method: "POST",
        procedure: "agents.register",
        inputSchema: RC.RegisterAgentExpandedInputSchema,
        outputSchema: RC.RegisterAgentOutputSchema,
      },
      input,
      options,
    );
  }

  heartbeatBatch(
    input: RC.HeartbeatBatchInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.HeartbeatBatchOutput> {
    return this.invoke(
      {
        method: "POST",
        procedure: "agents.heartbeatBatch",
        inputSchema: RC.HeartbeatBatchInputSchema,
        outputSchema: RC.HeartbeatBatchOutputSchema,
      },
      input,
      options,
    );
  }

  end(
    input: RC.EndAgentInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.AgentRecord> {
    return this.invoke(
      {
        method: "POST",
        procedure: "agents.end",
        inputSchema: RC.EndAgentInputSchema,
        outputSchema: RC.AgentRecordSchema,
      },
      input,
      options,
    );
  }

  list(
    input?: RC.ListAgentsInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.ListAgentsOutput> {
    return this.invoke(
      {
        method: "GET",
        procedure: "agents.list",
        inputSchema: RC.ListAgentsInputSchema.optional(),
        outputSchema: RC.ListAgentsOutputSchema,
      },
      input,
      options,
    );
  }

  discover(
    input: RC.DiscoverAgentsInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.DiscoverAgentsOutput> {
    return this.invoke(
      {
        method: "GET",
        procedure: "agents.discover",
        inputSchema: RC.DiscoverAgentsInputSchema,
        outputSchema: RC.DiscoverAgentsOutputSchema,
      },
      input,
      options,
    );
  }

  byKey(
    input: RC.AgentByKeyInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.AgentProfile> {
    return this.invoke(
      {
        method: "GET",
        procedure: "agents.byKey",
        inputSchema: RC.AgentByKeyInputSchema,
        outputSchema: RC.AgentProfileSchema,
      },
      input,
      options,
    );
  }

  ownership(
    input: RC.AgentByKeyInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<OC.AgentOwnership> {
    return this.invoke(
      {
        method: "GET",
        procedure: "agents.ownership",
        inputSchema: RC.AgentByKeyInputSchema,
        outputSchema: OC.AgentOwnershipOutputSchema,
      },
      input,
      options,
    );
  }

  orphans(
    input: OC.AgentOrphansInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<OC.AgentOrphansOutput> {
    return this.invoke(
      {
        method: "GET",
        procedure: "agents.orphans",
        inputSchema: OC.AgentOrphansInputSchema,
        outputSchema: OC.AgentOrphansOutputSchema,
      },
      input,
      options,
    );
  }

  resolveTarget(
    input: RC.ResolveTargetInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.ResolveTargetOutput> {
    return this.invoke(
      {
        method: "GET",
        procedure: "agents.resolveTarget",
        inputSchema: RC.ResolveTargetInputSchema,
        outputSchema: RC.ResolveTargetOutputSchema,
      },
      input,
      options,
    );
  }

  transcript(
    input: RC.AgentTranscriptInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.AgentTranscriptOutput> {
    return this.invoke(
      {
        method: "GET",
        procedure: "agents.transcript",
        inputSchema: RC.AgentTranscriptInputSchema,
        outputSchema: RC.AgentTranscriptOutputSchema,
      },
      input,
      options,
    );
  }

  planContent(
    input: RC.AgentPlanContentInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.AgentPlanContentOutput> {
    return this.invoke(
      {
        method: "GET",
        procedure: "agents.planContent",
        inputSchema: RC.AgentPlanContentInputSchema,
        outputSchema: RC.AgentPlanContentOutputSchema,
      },
      input,
      options,
    );
  }

  async upsertLinks(
    input: RC.UpsertAgentLinksExpandedInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.UpsertAgentLinksOutput> {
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
        RC.UpsertAgentLinksOutputSchema,
      );
    }
    return this.invoke(
      {
        method: "POST",
        procedure: "agents.upsertLinks",
        inputSchema: RC.UpsertAgentLinksExpandedInputSchema,
        outputSchema: RC.UpsertAgentLinksOutputSchema,
      },
      input,
      options,
    );
  }

  linksByRef(
    input: RC.LinksByRefInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.LinksByRefOutput> {
    return this.invoke(
      {
        method: "GET",
        procedure: "links.byRef",
        inputSchema: RC.LinksByRefInputSchema,
        outputSchema: RC.LinksByRefOutputSchema,
      },
      input,
      options,
    );
  }

  listLinksByKind(
    input: OC.LinksByKindInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<OC.LinksByKindOutput> {
    return this.invoke(
      {
        method: "GET",
        procedure: "links.byKind",
        inputSchema: OC.LinksByKindInputSchema,
        outputSchema: OC.LinksByKindOutputSchema,
      },
      input,
      options,
    );
  }

  async reportWorktree(
    input: AgentWorktreeReport,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.AgentWorktree> {
    const data = await this.registry.reportWorktree(input, {
      ...options,
      bestEffort: false,
    });
    return this.parseOutput("worktrees.report", data, RC.AgentWorktreeSchema);
  }

  async markWorktreeRemoved(
    input: AgentWorktreeRemovedInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.MarkWorktreeRemovedOutput> {
    const data = await this.registry.markWorktreeRemoved(input, {
      ...options,
      bestEffort: false,
    });
    return this.parseOutput(
      "worktrees.markRemoved",
      data,
      RC.MarkWorktreeRemovedOutputSchema,
    );
  }

  listWorktrees(
    input?: RC.ListWorktreesInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.ListWorktreesOutput> {
    return this.invoke(
      {
        method: "GET",
        procedure: "worktrees.list",
        inputSchema: RC.ListWorktreesInputSchema.optional(),
        outputSchema: RC.ListWorktreesOutputSchema,
      },
      input,
      options,
    );
  }

  upsertPlan(
    input: RC.UpsertPlanInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.AgentPlan> {
    return this.invoke(
      {
        method: "POST",
        procedure: "plans.upsert",
        inputSchema: RC.UpsertPlanInputSchema,
        outputSchema: RC.AgentPlanSchema,
      },
      input,
      options,
    );
  }

  listPlans(
    input?: RC.ListPlansInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<RC.ListPlansOutput> {
    return this.invoke(
      {
        method: "GET",
        procedure: "plans.list",
        inputSchema: RC.ListPlansInputSchema.optional(),
        outputSchema: RC.ListPlansOutputSchema,
      },
      input,
      options,
    );
  }

  private readonly wakeups = createWakeupClientMethods((spec) =>
    this.call(spec),
  );
  readonly enqueueWakeup = this.wakeups.enqueueWakeup;
  readonly claimPendingWakeups = this.wakeups.claimPendingWakeups;
  readonly ackWakeup = this.wakeups.ackWakeup;
  readonly listWakeups = this.wakeups.listWakeups;

  private invoke<TIn, TOut>(
    def: ProcedureDef<TIn, TOut>,
    rawInput: unknown,
    options?: AgentsRegistryCallOptions,
  ): Promise<TOut> {
    return this.call({ ...def, rawInput, options });
  }

  private procedureUrl(procedure: string): string {
    return `${this.baseUrl}${this.trpcPath || DEFAULT_TRPC_PATH}/${procedure}`;
  }

  private readonly parseOutput = <T>(p: string, d: unknown, s: z.ZodType<T>) =>
    parseAgentsClientOutput(p, this.procedureUrl(p), d, s);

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
