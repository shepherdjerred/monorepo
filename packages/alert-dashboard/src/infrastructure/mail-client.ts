import {
  createMailSender,
  type MailFetch,
  type MailSender,
} from "@shepherdjerred/mail/sender";
import { MailboxAddressSchema } from "@shepherdjerred/ops-model/email/mailbox.ts";
import { z } from "zod";

import type { MailMessage, MailPort } from "#application/ports";

export type MailClientOptions = {
  baseUrl: string;
  token: string;
  from: string;
  to: string;
  fetch?: MailFetch;
};

export class MailClient implements MailPort {
  readonly #from: string;
  readonly #to: string;
  readonly #sender: MailSender;

  constructor(options: MailClientOptions) {
    const parsedBaseUrl = z.url().safeParse(options.baseUrl);
    if (!parsedBaseUrl.success) throw parsedBaseUrl.error;
    const parsedToken = z.string().min(1).safeParse(options.token);
    if (!parsedToken.success) throw parsedToken.error;
    const parsedFrom = MailboxAddressSchema.safeParse(options.from);
    if (!parsedFrom.success) throw parsedFrom.error;
    const parsedTo = z.email().safeParse(options.to);
    if (!parsedTo.success) throw parsedTo.error;
    this.#from = parsedFrom.data;
    this.#to = parsedTo.data;
    this.#sender = createMailSender({
      baseUrl: parsedBaseUrl.data.replace(/\/+$/u, ""),
      token: parsedToken.data,
      timeoutMs: 15_000,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  }

  async send(input: MailMessage): Promise<void> {
    await this.#sender.send({
      to: [this.#to],
      from: this.#from,
      subject: input.subject,
      htmlBody: input.htmlBody,
      ...(input.plainBody === undefined ? {} : { plainBody: input.plainBody }),
      idempotencyKey: input.messageId,
      messageId: input.messageId,
      tag: input.tag ?? "alert-dashboard-opening",
    });
  }
}

export const disabledMail: MailPort = {
  send: () => Promise.reject(new Error("Mail is disabled")),
};
