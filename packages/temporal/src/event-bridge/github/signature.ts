import { verify } from "@octokit/webhooks-methods";
import { prWebhookSignatureFailuresTotal } from "#observability/metrics.ts";
import { jsonLog } from "#event-bridge/webhook-log.ts";

/**
 * Verify the `X-Hub-Signature-256` HMAC. Returns a `Response` to return on
 * failure, or `null` when the signature is valid. Extracted from the handler
 * to keep its cyclomatic complexity within bounds.
 */
export async function verifyWebhookSignature(
  secret: string,
  payload: string,
  signature: string,
  deliveryId: string,
): Promise<Response | null> {
  if (signature.length === 0) {
    prWebhookSignatureFailuresTotal.inc();
    jsonLog("warning", "Missing X-Hub-Signature-256", { deliveryId });
    return new Response("missing signature\n", { status: 401 });
  }

  let signatureOk: boolean;
  try {
    signatureOk = await verify(secret, payload, signature);
  } catch (error: unknown) {
    prWebhookSignatureFailuresTotal.inc();
    jsonLog("warning", "Signature verify threw", {
      deliveryId,
      error: error instanceof Error ? error.message : String(error),
    });
    return new Response("bad signature\n", { status: 401 });
  }

  if (!signatureOk) {
    prWebhookSignatureFailuresTotal.inc();
    jsonLog("warning", "Bad X-Hub-Signature-256", { deliveryId });
    return new Response("bad signature\n", { status: 401 });
  }

  return null;
}
