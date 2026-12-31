import type { z } from "zod";
import type {
  MailboxActionPort,
  MarkAsSpamInput,
  MoveMessageInput,
  MoveMessageResult,
} from "@shepherdjerred/antispam/engine/types.ts";
import {
  AccountsListSchema,
  EventsListSchema,
  MailboxEventSchema,
  MailboxMessageSchema,
  MessagesListSchema,
  MoveMessageResponseSchema,
  TrpcErrorEnvelopeSchema,
  TrpcSuccessEnvelopeSchema,
  type MailboxAccount,
  type MailboxEvent,
  type MailboxMessage,
} from "./schemas.ts";
import { readSseEventStream } from "./sse.ts";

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
  readonly getRawMessage?: (messageId: string) => Promise<Uint8Array | null>;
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

  async markAsSpam(input: MarkAsSpamInput): Promise<MoveMessageResult> {
    return this.trpcMutation(
      "actions.markAsSpam",
      {
        idempotencyKey: input.idempotencyKey,
        accountId: input.accountId,
        messageId: input.messageId,
        reason: input.reason,
      },
      MoveMessageResponseSchema,
    );
  }

  async getRawMessage(messageId: string): Promise<Uint8Array | null> {
    const url = `${this.baseUrl}/v1/messages/${encodeURIComponent(messageId)}/raw`;
    const response = await this.fetchImpl(url, {
      method: "GET",
      headers: this.buildHeaders(),
    });
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new MailboxClientError(
        `Mailbox raw fetch /v1/messages/${messageId}/raw failed with HTTP ${String(response.status)}`,
        response.status,
      );
    }
    return new Uint8Array(await response.arrayBuffer());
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
