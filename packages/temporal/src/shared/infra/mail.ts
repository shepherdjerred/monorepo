import { createMailSender, type MailFetch } from "@shepherdjerred/mail/sender";

export type MailConfig = {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  fetch?: MailFetch;
};

export type MailSendInput = {
  to: string;
  from: string;
  subject: string;
  htmlBody: string;
  plainBody?: string;
  headers?: Record<string, string>;
  messageId?: string;
  idempotencyKey?: string;
  tag: string;
  /**
   * Abandons the request. Report delivery uses this so an attempt whose lease
   * can be taken over cannot still have a message in flight.
   */
  signal?: AbortSignal;
};

export type MailSendResult = {
  messageId: string;
  recipientId: number | "unknown";
  subject: string;
  tag: string;
};

/**
 * Resolve `MAIL_API_URL` and `MAIL_API_TOKEN` from the environment.
 * Throws when either required variable is unset or empty.
 */
export function readMailConfigFromEnv(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): MailConfig {
  const baseUrl = env["MAIL_API_URL"]?.trim();
  const token = env["MAIL_API_TOKEN"]?.trim();
  if (
    baseUrl === undefined ||
    baseUrl === "" ||
    token === undefined ||
    token === ""
  ) {
    throw new Error(
      "Missing email configuration: MAIL_API_URL, MAIL_API_TOKEN",
    );
  }
  return { baseUrl: baseUrl.replace(/\/+$/u, ""), token };
}

/**
 * Send an email via the first-party `@shepherdjerred/mail` tRPC submission API
 * (`@shepherdjerred/mail/sender`).
 *
 * Config is injected (defaults to env-resolved) so tests can drive the
 * function without mutating process state.
 */
export async function sendMailEmail(
  input: MailSendInput,
  config: MailConfig = readMailConfigFromEnv(),
): Promise<MailSendResult> {
  const sender = createMailSender({
    baseUrl: config.baseUrl.replace(/\/+$/u, ""),
    token: config.token,
    ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }),
    ...(config.fetch === undefined ? {} : { fetch: config.fetch }),
  });

  const sent = await sender.send(
    {
      to: [input.to],
      from: input.from,
      subject: input.subject,
      htmlBody: input.htmlBody,
      ...(input.plainBody === undefined ? {} : { plainBody: input.plainBody }),
      ...(input.headers === undefined ? {} : { headers: input.headers }),
      ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
      ...(input.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: input.idempotencyKey }),
      tag: input.tag,
    },
    input.signal === undefined ? undefined : { signal: input.signal },
  );

  return {
    messageId: sent.id,
    recipientId: "unknown" as const,
    subject: input.subject,
    tag: input.tag,
  };
}
