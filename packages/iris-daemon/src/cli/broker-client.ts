import { EXEC_TOKEN_HEADER } from "#src/node/sandbox/exec-tokens.ts";
import {
  BrokerResponseSchema,
  type BrokerRequest,
  type BrokerResponse,
} from "@shepherdjerred/iris-protocol/approvals";

export async function sendBrokerRequest(
  requestBody: BrokerRequest,
): Promise<BrokerResponse> {
  const socketPath = Bun.env["IRIS_BROKER_SOCK"] ?? "";
  if (socketPath === "") {
    console.error("IRIS_BROKER_SOCK is not set");
    process.exit(1);
  }

  const res = await fetch("http://localhost/broker", {
    unix: socketPath,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [EXEC_TOKEN_HEADER]: Bun.env["IRIS_EXEC_TOKEN"] ?? "",
    },
    body: JSON.stringify(requestBody),
    // The reply can wait on a person for 10 minutes; Bun gives up after 5.
    timeout: false,
    signal: AbortSignal.timeout(15 * 60_000),
  });

  return BrokerResponseSchema.parse(await res.json());
}

export async function invokeBrokerCli(
  buildRequest: (ctx: {
    readonly sessionId: string;
    readonly idempotencyKey: string;
  }) => BrokerRequest,
): Promise<void> {
  const requestBody = buildRequest({
    sessionId: Bun.env["IRIS_SESSION_ID"] ?? "home",
    idempotencyKey: crypto.randomUUID(),
  });

  const parsed = await sendBrokerRequest(requestBody);
  if (parsed.stdout !== undefined && parsed.stdout !== "") {
    process.stdout.write(parsed.stdout);
  }
  if (parsed.stderr !== undefined && parsed.stderr !== "") {
    process.stderr.write(parsed.stderr);
  }
  if (!parsed.ok) {
    if (parsed.error !== undefined) console.error(parsed.error);
    process.exit(parsed.exitCode ?? 1);
  }
}
