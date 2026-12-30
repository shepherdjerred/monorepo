import { signature } from "./primitives.ts";

export function sourceEventKey(
  product: string,
  environment: string,
  channel: string,
  eventId: string,
) {
  return signature([product, environment, channel, eventId]);
}

/** Match the requester and text recorded by Scout for an immutable old event. */
export function scoutHistoricalSignature(requesterId: string, body: string) {
  return `scout-history:${signature([requesterId, body.trim()])}`;
}
