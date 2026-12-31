import { z } from "zod";
import type {
  IncomingEmail,
  MailboxActionPort,
  MoveMessageInput,
  MoveMessageResult,
} from "@shepherdjerred/antispam/engine/types.ts";
import { readSseEventStream } from "./sse.ts";

const BigIntLikeSchema = z
  .union([z.bigint(), z.number().int(), z.string().regex(/^-?\d+$/u)])
  .transform(BigInt);

export const MailboxAccountSchema = z.object({
  id: z.string().min(1),
  emailAddress: z.string().min(1),
  provider: z.string().min(1),
  status: z.string().optional(),
  createdAt: z.string().optional(),
});
export type MailboxAccount = z.infer<typeof MailboxAccountSchema>;

export const MailboxEventSchema = z
  .object({
    eventSeq: BigIntLikeSchema,
    type: z.string().min(1).optional(),
    kind: z.string().min(1).optional(),
    accountId: z.string().min(1),
    messageId: z.string().nullable().optional(),
    folderPath: z.string().nullable().optional(),
    fromFolderPath: z.string().nullable().optional(),
    toFolderPath: z.string().nullable().optional(),
    occurredAt: z.string().optional(),
    createdAt: z.string().optional(),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (value) => value.type !== undefined || value.kind !== undefined,
    "MailboxEvent requires type or kind",
  )
  .transform(({ kind, createdAt, ...rest }) => ({
    ...rest,
    type: rest.type ?? kind ?? "",
    ...(createdAt !== undefined && rest.occurredAt === undefined
      ? { occurredAt: createdAt }
      : {}),
  }));
export type MailboxEvent = z.infer<typeof MailboxEventSchema>;

const SpamHeadersFieldSchema = z
  .union([
    z.string(),
    z
      .record(z.string(), z.unknown())
      .transform((value) => JSON.stringify(value)),
  ])
  .nullable()
  .optional();

export const MailboxMessageSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  folderPath: z.string().default("INBOX"),
  subject: z.string().default(""),
  fromAddress: z.string().default(""),
  toAddresses: z.array(z.string()).default([]),
  receivedAt: z.string().default(() => new Date().toISOString()),
  excerptText: z.string().nullable().optional(),
  replyTo: z.string().nullable().optional(),
  returnPath: z.string().nullable().optional(),
  deliveredTo: z.string().nullable().optional(),
  stableKey: z.string().nullable().optional(),
  inReplyTo: z.string().nullable().optional(),
  referencesHeader: z.string().nullable().optional(),
  authenticationResults: z.string().nullable().optional(),
  listUnsubscribe: z.string().nullable().optional(),
  listId: z.string().nullable().optional(),
  xSpamHeadersJson: SpamHeadersFieldSchema,
  contentSha256: z.string().nullable().optional(),
  eventSeq: BigIntLikeSchema.default(0n),
});
export type MailboxMessage = z.infer<typeof MailboxMessageSchema>;

export type ListMessagesParams = {
  readonly accountId?: string | undefined;
  readonly folderPath?: string | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
};

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type MailboxClientOptions = {
  readonly baseUrl: string;
  readonly token?: string | undefined;
  readonly fetch?: FetchLike | undefined;
};

/**
 * Consumer interface for `packages/mailbox` (`:7496`).
 * Extends `MailboxActionPort` — strictly move-only, never delete or expunge.
 */
export type MailboxClientPort = MailboxActionPort & {
  readonly listAccounts: () => Promise<readonly MailboxAccount[]>;
  readonly listEventsSince: (
    sinceEventSeq: bigint,
    limit?: number,
  ) => Promise<readonly MailboxEvent[]>;
  readonly getMessage: (messageId: string) => Promise<MailboxMessage | null>;
  readonly listMessages: (
    params?: ListMessagesParams,
  ) => Promise<readonly MailboxMessage[]>;
  readonly streamEvents: (
    sinceEventSeq: bigint,
    onEvent: (event: MailboxEvent) => Promise<void> | void,
    signal?: AbortSignal,
  ) => Promise<void>;
};

export class MailboxClientError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "MailboxClientError";
  }
}

const TrpcErrorEnvelopeSchema = z.object({
  error: z.object({
    message: z.string(),
    data: z
      .object({
        code: z.string().optional(),
        httpStatus: z.number().optional(),
      })
      .optional(),
  }),
});

const TrpcSuccessEnvelopeSchema = z.object({
  result: z.object({ data: z.unknown() }),
});

const MoveMessageResponseSchema = z.union([
  z.object({ actionId: z.string().min(1) }),
  z
    .object({ id: z.string().min(1) })
    .transform((value) => ({ actionId: value.id })),
  z
    .object({ actionLog: z.object({ id: z.string().min(1) }) })
    .transform((value) => ({ actionId: value.actionLog.id })),
]);

const AccountsListSchema = z.union([
  z.array(MailboxAccountSchema),
  z
    .object({ accounts: z.array(MailboxAccountSchema) })
    .transform((v) => v.accounts),
  z.object({ items: z.array(MailboxAccountSchema) }).transform((v) => v.items),
]);
const EventsListSchema = z.union([
  z.array(MailboxEventSchema),
  z.object({ events: z.array(MailboxEventSchema) }).transform((v) => v.events),
  z.object({ items: z.array(MailboxEventSchema) }).transform((v) => v.items),
]);
const MessagesListSchema = z.union([
  z.array(MailboxMessageSchema),
  z
    .object({ messages: z.array(MailboxMessageSchema) })
    .transform((v) => v.messages),
  z.object({ items: z.array(MailboxMessageSchema) }).transform((v) => v.items),
]);

export function toIncomingEmail(
  message: MailboxMessage,
  eventSeq?: bigint,
): IncomingEmail {
  return {
    id: message.id,
    accountId: message.accountId,
    folderPath: message.folderPath,
    subject: message.subject,
    fromAddress: message.fromAddress,
    toAddresses: message.toAddresses,
    receivedAt: message.receivedAt,
    excerptText: message.excerptText ?? null,
    replyTo: message.replyTo ?? null,
    returnPath: message.returnPath ?? null,
    deliveredTo: message.deliveredTo ?? null,
    inReplyTo: message.inReplyTo ?? null,
    referencesHeader: message.referencesHeader ?? null,
    authenticationResults: message.authenticationResults ?? null,
    listUnsubscribe: message.listUnsubscribe ?? null,
    listId: message.listId ?? null,
    xSpamHeadersJson: message.xSpamHeadersJson ?? null,
    contentSha256: message.contentSha256 ?? null,
    eventSeq: eventSeq ?? message.eventSeq,
  };
}

export class MailboxClient implements MailboxClientPort {
  private readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly fetchImpl: FetchLike;

  constructor(options: MailboxClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/u, "");
    this.token = options.token;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private buildHeaders(contentType?: string): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.token !== undefined && this.token.length > 0) {
      headers["Authorization"] = `Bearer ${this.token}`;
    }
    if (contentType !== undefined) {
      headers["Content-Type"] = contentType;
    }
    return headers;
  }

  private async trpcQuery<T>(
    procedure: string,
    input: unknown,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const queryString =
      input === undefined
        ? ""
        : `?input=${encodeURIComponent(JSON.stringify(input))}`;
    const url = `${this.baseUrl}/trpc/${procedure}${queryString}`;
    const response = await this.fetchImpl(url, {
      method: "GET",
      headers: this.buildHeaders(),
    });
    const data = await this.unwrapTrpcResponse(response, procedure);
    return schema.parse(data);
  }

  private async trpcMutation<T>(
    procedure: string,
    input: unknown,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const url = `${this.baseUrl}/trpc/${procedure}`;
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: this.buildHeaders("application/json"),
      body: JSON.stringify(input),
    });
    const data = await this.unwrapTrpcResponse(response, procedure);
    return schema.parse(data);
  }

  private async unwrapTrpcResponse(
    response: Response,
    procedure: string,
  ): Promise<unknown> {
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new MailboxClientError(
        `Mailbox tRPC ${procedure} returned non-JSON response (HTTP ${String(response.status)})`,
        response.status,
      );
    }

    const errorParsed = TrpcErrorEnvelopeSchema.safeParse(body);
    if (errorParsed.success) {
      throw new MailboxClientError(
        errorParsed.data.error.message,
        errorParsed.data.error.data?.httpStatus ?? response.status,
        errorParsed.data.error.data?.code,
      );
    }

    if (!response.ok) {
      throw new MailboxClientError(
        `Mailbox tRPC ${procedure} failed with HTTP ${String(response.status)}`,
        response.status,
      );
    }

    return TrpcSuccessEnvelopeSchema.parse(body).result.data;
  }

  async listAccounts(): Promise<readonly MailboxAccount[]> {
    return this.trpcQuery("accounts.list", undefined, AccountsListSchema);
  }

  async listEventsSince(
    sinceEventSeq: bigint,
    limit?: number,
  ): Promise<readonly MailboxEvent[]> {
    const input = {
      sinceEventSeq: sinceEventSeq.toString(),
      ...(limit === undefined ? {} : { limit }),
    };
    return this.trpcQuery("events.since", input, EventsListSchema);
  }

  async getMessage(messageId: string): Promise<MailboxMessage | null> {
    try {
      return await this.trpcQuery(
        "messages.get",
        { id: messageId, messageId },
        MailboxMessageSchema.nullable(),
      );
    } catch (error) {
      if (
        error instanceof MailboxClientError &&
        (error.status === 404 || error.code === "NOT_FOUND")
      ) {
        return null;
      }
      throw error;
    }
  }

  async listMessages(
    params: ListMessagesParams = {},
  ): Promise<readonly MailboxMessage[]> {
    const input = {
      ...(params.accountId === undefined
        ? {}
        : { accountId: params.accountId }),
      ...(params.folderPath === undefined
        ? {}
        : { folderPath: params.folderPath }),
      ...(params.limit === undefined ? {} : { limit: params.limit }),
      ...(params.cursor === undefined ? {} : { cursor: params.cursor }),
    };
    return this.trpcQuery("messages.list", input, MessagesListSchema);
  }

  async moveMessage(input: MoveMessageInput): Promise<MoveMessageResult> {
    return this.trpcMutation(
      "actions.moveMessage",
      {
        idempotencyKey: input.idempotencyKey,
        accountId: input.accountId,
        messageId: input.messageId,
        targetFolder: input.targetFolder,
        reason: input.reason,
      },
      MoveMessageResponseSchema,
    );
  }

  async streamEvents(
    sinceEventSeq: bigint,
    onEvent: (event: MailboxEvent) => Promise<void> | void,
    signal?: AbortSignal,
  ): Promise<void> {
    const url = `${this.baseUrl}/v1/events?since=${encodeURIComponent(sinceEventSeq.toString())}`;
    const response = await this.fetchImpl(url, {
      method: "GET",
      headers: { ...this.buildHeaders(), Accept: "text/event-stream" },
      ...(signal === undefined ? {} : { signal }),
    });

    if (!response.ok) {
      throw new MailboxClientError(
        `Mailbox SSE /v1/events failed with HTTP ${String(response.status)}`,
        response.status,
      );
    }

    if (response.body === null) {
      return;
    }

    await readSseEventStream(
      response.body,
      (raw) => MailboxEventSchema.parse(raw),
      onEvent,
      signal,
    );
  }
}

export function createMailboxClient(
  options: MailboxClientOptions,
): MailboxClient {
  return new MailboxClient(options);
}
