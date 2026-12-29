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
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requestBody),
  });

  return BrokerResponseSchema.parse(await res.json());
}

export async function invokeBrokerCli(
  buildRequest: (ctx: {
    readonly sessionId: string;
    readonly toolCallId: string | undefined;
    readonly idempotencyKey: string;
  }) => BrokerRequest,
): Promise<void> {
  const requestBody = buildRequest({
    sessionId: Bun.env["IRIS_SESSION_ID"] ?? "home",
    toolCallId: Bun.env["IRIS_TOOL_CALL_ID"],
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
