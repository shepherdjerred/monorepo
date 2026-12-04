import { createConsoleClient } from "@shepherdjerred/console-server/caller";
import type {
  MessageReceiptResponse,
  SendMessageRequest,
  SendMessageResponse,
} from "@shepherdjerred/mail/shared/contract.ts";
import type { MailApiRouter } from "@shepherdjerred/mail/shared/trpc-contract.ts";
import { TRPCClientError } from "@trpc/client";
import { z } from "zod";

export type MailFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type MailSenderOptions = {
  /** The submission API, e.g. `http://mail.mail.svc.cluster.local:7371`. */
  readonly baseUrl: string;
  /** The caller's bearer token from `MAIL_CLIENTS_JSON`. */
  readonly token: string;
  /** @default 30_000 */
  readonly timeoutMs?: number;
  /** The HTTP transport; tests route it to the mail server's app. */
  readonly fetch?: MailFetch;
};

export type MailCallOptions = {
  /** Abandons the call (the request is cancelled). */
  readonly signal?: AbortSignal;
};

export type MailSender = {
  /** Queues one message; replays an `idempotencyKey` as `deduplicated`. */
  readonly send: (
    message: SendMessageRequest,
    options?: MailCallOptions,
  ) => Promise<SendMessageResponse>;
  /** The delivery receipt of a message this caller sent. */
  readonly receipt: (
    id: string,
    options?: MailCallOptions,
  ) => Promise<MessageReceiptResponse>;
};

/**
 * Why a call failed, so a caller can choose retry or give up without reading
 * tRPC's error shape: `unreachable` means no answer arrived (the outcome of a
 * send is then unknown).
 */
export type MailFailureKind =
  | "invalid"
  | "unauthorized"
  | "forbidden"
  | "not-found"
  | "rate-limited"
  | "failed"
  | "unreachable";

export class MailCallError extends Error {
  override readonly name = "MailCallError";
  readonly kind: MailFailureKind;
  /** The HTTP status the API answered with, when it answered. */
  readonly status: number | undefined;

  constructor(
    kind: MailFailureKind,
    status: number | undefined,
    message: string,
  ) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

const KIND_BY_STATUS: Readonly<Record<number, MailFailureKind>> = {
  400: "invalid",
  401: "unauthorized",
  403: "forbidden",
  404: "not-found",
  429: "rate-limited",
};

const ErrorDataSchema = z.object({ httpStatus: z.number().int() });
const ErrorMetaSchema = z.object({
  response: z.object({ status: z.number().int() }),
});

/** The status the API answered with: tRPC's error data, else the response. */
function statusOf(data: unknown, meta: unknown): number | undefined {
  return (
    ErrorDataSchema.safeParse(data).data?.httpStatus ??
    ErrorMetaSchema.safeParse(meta).data?.response.status
  );
}

/** Every failure leaves the sender as a `MailCallError`. */
function toMailCallError(error: unknown): unknown {
  if (!(error instanceof TRPCClientError)) {
    return error;
  }
  const status = statusOf(error.data, error.meta);
  return status === undefined
    ? new MailCallError("unreachable", undefined, error.message)
    : new MailCallError(
        KIND_BY_STATUS[status] ?? "failed",
        status,
        `Mail API returned ${String(status)}: ${error.message}`,
      );
}

async function call<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw toMailCallError(error);
  }
}

/**
 * The typed client for the mail submission API's tRPC procedures. Types come
 * from the server's router, and the server validates every request and
 * response against the shared contract.
 */
export function createMailSender(options: MailSenderOptions): MailSender {
  const client = createConsoleClient<MailApiRouter>({
    url: options.baseUrl,
    token: options.token,
    ...(options.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.timeoutMs }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  return {
    send: async (message, callOptions) =>
      call(async () =>
        client.messages.send.mutate(message, {
          ...(callOptions?.signal === undefined
            ? {}
            : { signal: callOptions.signal }),
        }),
      ),
    receipt: async (id, callOptions) =>
      call(async () =>
        client.messages.receipt.query(
          { id },
          {
            ...(callOptions?.signal === undefined
              ? {}
              : { signal: callOptions.signal }),
          },
        ),
      ),
  };
}
