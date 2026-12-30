import {
  AGENT_IDENTITY_HEADER,
  decodeAgentIdentityHeader,
} from "@shepherdjerred/agent-identity/schema";
import type { ConsoleIdentity } from "@shepherdjerred/console-server";
import { TRPCError } from "@trpc/server";
import {
  ProductSchema,
  type AdapterScope,
  type Principal,
} from "@shepherdjerred/ops-model/support/contract.ts";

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
    identity.kind !== "machine" ||
    !identity.scopes.includes(adapterScope(scope, purpose))
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Credential cannot access this intake or delivery channel",
    });
  }
}
