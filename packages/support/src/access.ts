import {
  AGENT_IDENTITY_HEADER,
  decodeAgentIdentityHeader,
} from "@shepherdjerred/agent-identity/schema";
import type { ConsoleIdentity } from "@shepherdjerred/console-server";
import { TRPCError } from "@trpc/server";
import {
  ProductSchema,
  type AdapterScope,
  type Inbound,
  type Principal,
} from "@shepherdjerred/ops-model/support/contract.ts";
import {
  tsmcHistoryScope,
  TsmcHistoryScopeSchema,
  type TsmcHistoryScope,
} from "@shepherdjerred/ops-model/support/tsmc.ts";
import { z } from "zod";

export const agentScope = "support:agent";
export const hubScope = "support:counts";

export type GitHubAdapterPurpose = "ingest" | "delivery";

export function adapterScope(
  input: AdapterScope,
  purpose?: GitHubAdapterPurpose,
): string {
  const scope = `support:adapter:${input.product}:${input.environment}:${input.channel}`;
  return purpose === undefined ? scope : `${scope}:${purpose}`;
}

function attribution(request: Request): string | null {
  const header = request.headers.get(AGENT_IDENTITY_HEADER);
  if (header === null) return null;
  try {
    const actor = decodeAgentIdentityHeader(header);
    return actor.kind === "human" ? null : actor.key;
  } catch {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Invalid agent attribution header",
    });
  }
}

export function casePrincipal(
  identity: ConsoleIdentity,
  request: Request,
  write: boolean,
): Principal {
  if (identity.kind === "viewer") {
    return { role: "operator", id: identity.login };
  }
  if (identity.kind === "machine" && identity.scopes.includes(agentScope)) {
    const actor = attribution(request);
    if (write && actor === null) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Agent writes require native agent attribution",
      });
    }
    return {
      role: "agent",
      id: actor ?? identity.id,
      products: ProductSchema.options.filter((product) =>
        identity.scopes.includes(`support:product:${product}`),
      ),
    };
  }
  throw new TRPCError({
    code: "UNAUTHORIZED",
    message: "Support operator or agent credential required",
  });
}

export function requireOperator(actor: Principal): void {
  if (actor.role !== "operator") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Operator required" });
  }
}

export function requireAdapter(
  identity: ConsoleIdentity,
  scope: AdapterScope,
  purpose?: GitHubAdapterPurpose,
): void {
  if (
    scope.product === "tsmc" ||
    identity.kind !== "machine" ||
    !identity.scopes.includes(adapterScope(scope, purpose))
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Credential cannot access this intake or delivery channel",
    });
  }
}

export function requireRequesterAdapter(
  identity: ConsoleIdentity,
  input: (AdapterScope & { requesterId: string | null }) | Inbound,
): void {
  if (input.product === "tsmc") requireTsmcIntake(identity, input);
  else requireAdapter(identity, input);
}

type Requester = {
  readonly environment: TsmcHistoryScope["environment"];
  readonly requesterId: string | null;
};
type InboundRequest = Requester & {
  readonly eventId: string;
  readonly caseId?: string | undefined;
  readonly conversationId: string;
  readonly context: Readonly<Record<string, string>>;
};

function uuidKey(key: string, prefix: string): boolean {
  return (
    key.startsWith(prefix) &&
    z.uuid().safeParse(key.slice(prefix.length)).success
  );
}

function requireTsmcSourceKey(request: InboundRequest, server: string): void {
  const ticketPrefix = `${server}:ticket:`;
  const isFollowUp = request.caseId !== undefined;
  const sourceServer = request.context["server"];
  if (
    !uuidKey(request.conversationId, `tsmc:${ticketPrefix}`) ||
    !uuidKey(
      request.eventId,
      isFollowUp ? `${server}:comment:` : ticketPrefix,
    ) ||
    (sourceServer !== undefined && sourceServer !== server) ||
    (!isFollowUp &&
      (sourceServer !== server ||
        request.conversationId !== `tsmc:${request.eventId}`))
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "TSMC source identity does not match the requester server",
    });
  }
}

function requireTsmcIntake(
  identity: ConsoleIdentity,
  request: Requester | InboundRequest,
): void {
  const requester = request.requesterId?.split(":") ?? [];
  const [server, player] = requester;
  const scope = TsmcHistoryScopeSchema.safeParse({
    environment: request.environment,
    server,
  }).data;
  if (
    scope === undefined ||
    identity.kind !== "machine" ||
    requester.length !== 2 ||
    !z.uuid().safeParse(player).success ||
    !identity.scopes.includes(tsmcHistoryScope(scope, "intake"))
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Credential cannot access this TSMC server",
    });
  }
  if ("eventId" in request) requireTsmcSourceKey(request, scope.server);
}
