import { z } from "zod";
import { jsonLog } from "#event-bridge/webhook-log.ts";
import { verifyWebhookSignature } from "./signature.ts";

export type SupportGitHubEvent = "issues" | "issue_comment";
export type SupportEventSink = (
  event: SupportGitHubEvent,
  payload: unknown,
) => Promise<void>;

const responseBody = z.object({ result: z.object({ data: z.unknown() }) });
const upstream =
  "http://support.support.svc.cluster.local:7486/trpc/adapters.githubEvent";

export function createSupportEventSink(
  token: string,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
): SupportEventSink {
  return async (event, payload) => {
    const response = await request(upstream, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ environment: "prod", event, payload }),
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
    if (
      !response.ok ||
      !responseBody.safeParse(await response.json()).success
    ) {
      throw new Error("Support did not accept the GitHub event");
    }
  };
}

export async function handleSupportEvent(args: {
  event: SupportGitHubEvent;
  secret: string;
  payload: string;
  signature: string;
  deliveryId: string;
  forward: SupportEventSink | undefined;
}): Promise<Response> {
  const { event, secret, payload, signature, deliveryId, forward } = args;
  if (forward === undefined) return new Response("ignored\n");
  const failure = await verifyWebhookSignature(
    secret,
    payload,
    signature,
    deliveryId,
  );
  if (failure !== null) return failure;
  let decoded: unknown;
  try {
    decoded = JSON.parse(payload);
  } catch {
    return new Response("bad payload\n", { status: 400 });
  }
  try {
    await forward(event, decoded);
    return new Response("ok\n");
  } catch {
    jsonLog("warning", "Could not forward GitHub event to Support", {
      deliveryId,
    });
    return new Response("Support unavailable\n", { status: 503 });
  }
}
