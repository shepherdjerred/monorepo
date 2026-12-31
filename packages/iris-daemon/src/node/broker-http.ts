import {
  BrokerRequestSchema,
  type BrokerRequest,
  type BrokerResponse,
} from "@shepherdjerred/iris-protocol/approvals";
import {
  EXEC_TOKEN_HEADER,
  type ExecOwner,
  type ExecTokenRegistry,
} from "#src/node/sandbox/exec-tokens.ts";

/** Replaces what the command says about itself with what the daemon knows. */
function bindToOwner(req: BrokerRequest, owner: ExecOwner): BrokerRequest {
  const bound = {
    ...req,
    sessionId: owner.sessionId,
    toolCallId: owner.toolCallId,
  };
  return bound.action === "delegate_ask"
    ? { ...bound, depth: owner.delegateDepth }
    : bound;
}

function refuse(status: number, error: string): Response {
  return Response.json({ ok: false, error }, { status });
}

/** The broker's socket: only a command that is running now may ask. */
export async function handleBrokerHttp(
  request: Request,
  execTokens: ExecTokenRegistry,
  handle: (req: BrokerRequest) => Promise<BrokerResponse>,
): Promise<Response> {
  if (request.method !== "POST") return refuse(405, "Method not allowed");
  const owner = execTokens.resolve(request.headers.get(EXEC_TOKEN_HEADER));
  if (owner === null) {
    return refuse(
      401,
      "This request does not come from a running Iris command",
    );
  }
  try {
    const parsed = BrokerRequestSchema.safeParse(await request.json());
    if (!parsed.success) return refuse(400, parsed.error.message);
    const response = await handle(bindToOwner(parsed.data, owner));
    return Response.json(response, { status: response.ok ? 200 : 403 });
  } catch (error) {
    return refuse(
      400,
      error instanceof Error ? error.message : "Invalid request",
    );
  }
}
