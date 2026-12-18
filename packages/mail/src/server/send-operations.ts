import { MailboxAddressSchema } from "@shepherdjerred/ops-model/email/mailbox.ts";
import type {
  SendMessageRequest,
  SendMessageResponse,
} from "@shepherdjerred/mail/shared/contract.ts";
import {
  isSenderDomainAllowed,
  type AuthenticatedMailClient,
  type MailClientsMap,
} from "./auth.ts";
import type { MailSettings } from "./config.ts";
import type { MailMetrics } from "./metrics.ts";
import { synthesizeMimeMessage } from "./mime.ts";
import { MAX_SMTP_MESSAGE_BYTES } from "./smtp-protocol.ts";
import type { MailRepository } from "./store-types.ts";

const TEN_MINUTES_MS = 10 * 60 * 1000;

/** What the REST send route and the `messages.send` procedure both need. */
export type SendDependencies = {
  readonly store: MailRepository;
  readonly clients: MailClientsMap;
  readonly getSettings: () => Promise<MailSettings>;
  readonly onMessageQueued: () => void;
  readonly metrics?: MailMetrics;
  readonly now?: () => Date;
};

/** Which API surface a caller used; the deletion gate for the REST routes. */
export type ApiSurface = "rest" | "trpc";

export type SendRefusal = {
  readonly kind: "refused";
  /** The REST status; tRPC maps it to the matching error code. */
  readonly status: 400 | 403 | 429;
  readonly error: string;
};

export type SendOutcome =
  | {
      readonly kind: "accepted";
      readonly response: SendMessageResponse;
    }
  | SendRefusal;

function refuse(status: SendRefusal["status"], error: string): SendRefusal {
  return { kind: "refused", status, error };
}

/** Mailbox syntax and the caller's sender-domain allowlist. */
function checkAddresses(
  data: SendMessageRequest,
  client: AuthenticatedMailClient,
): SendRefusal | undefined {
  const from = MailboxAddressSchema.safeParse(data.from);
  if (!from.success) {
    return refuse(400, "Invalid sender mailbox address");
  }
  const invalidRecipient = data.to.find(
    (recipient) => !MailboxAddressSchema.safeParse(recipient).success,
  );
  if (invalidRecipient !== undefined) {
    return refuse(
      400,
      `Invalid recipient mailbox address: ${invalidRecipient}`,
    );
  }
  return isSenderDomainAllowed(from.data, client.config)
    ? undefined
    : refuse(403, "Sender domain is not authorized for this client");
}

function countIngested(
  deps: SendDependencies,
  clientId: string,
  deduplicated: boolean,
): void {
  deps.metrics?.messagesIngestedTotal.inc({
    protocol: "http",
    client_id: clientId,
    deduplicated: deduplicated ? "true" : "false",
  });
}

/**
 * Queues one structured message for an authenticated caller: address and
 * domain checks, idempotent replay, the per-caller rate limit, MIME synthesis
 * and the durable outbox write. REST and tRPC store exactly the same row.
 */
export async function submitMessage(
  deps: SendDependencies,
  client: AuthenticatedMailClient,
  data: SendMessageRequest,
): Promise<SendOutcome> {
  const refused = checkAddresses(data, client);
  if (refused !== undefined) {
    return refused;
  }

  if (data.idempotencyKey !== undefined) {
    const existing = await deps.store.findByIdempotencyKey(
      client.clientId,
      data.idempotencyKey,
    );
    if (existing !== null) {
      countIngested(deps, client.clientId, true);
      return {
        kind: "accepted",
        response: {
          id: existing.id,
          rfcMessageId: existing.rfcMessageId,
          status: existing.status,
          deduplicated: true,
        },
      };
    }
  }

  const settings = await deps.getSettings();
  const now = (deps.now ?? (() => new Date()))();
  const sinceIso = new Date(now.getTime() - TEN_MINUTES_MS).toISOString();
  if (
    (await deps.store.countClientMessagesSince(client.clientId, sinceIso)) >=
    settings.maxPerClientPerTenMinutes
  ) {
    return refuse(429, "Rate limit exceeded");
  }

  let synthesized;
  try {
    synthesized = await synthesizeMimeMessage(data);
  } catch (error) {
    return refuse(
      400,
      error instanceof Error ? error.message : "Invalid MIME content",
    );
  }
  if (synthesized.rawMime.byteLength > MAX_SMTP_MESSAGE_BYTES) {
    return refuse(400, "Synthesized MIME exceeds 25 MiB maximum size");
  }

  const enqueued = await deps.store.enqueueMessage({
    clientId: client.clientId,
    protocol: "http",
    idempotencyKey: data.idempotencyKey ?? null,
    rfcMessageId: synthesized.rfcMessageId,
    mailFrom: synthesized.mailFrom,
    recipients: synthesized.recipients,
    fromHeader: synthesized.fromHeader,
    toHeader: synthesized.toHeader,
    subject: synthesized.subject,
    tag: data.tag ?? null,
    plainBody: synthesized.plainBody,
    htmlBody: synthesized.htmlBody,
    headers: synthesized.headers,
    rawMime: synthesized.rawMime,
    nowIso: now.toISOString(),
    retentionDays: settings.retentionDays,
  });
  countIngested(deps, client.clientId, enqueued.deduplicated);
  if (!enqueued.deduplicated) {
    deps.onMessageQueued();
  }
  return {
    kind: "accepted",
    response: {
      id: enqueued.message.id,
      rfcMessageId: enqueued.message.rfcMessageId,
      status: enqueued.message.status,
      deduplicated: enqueued.deduplicated,
    },
  };
}
