import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { createTRPCClient, httpLink, TRPCClientError } from "@trpc/client";
import type {
  TRPCBuiltRouter,
  TRPCDefaultErrorShape,
  TRPCMutationProcedure,
  TRPCQueryProcedure,
} from "@trpc/server";
import { z } from "zod";
import { timedFetch } from "#lib/trpc-link.ts";

export const MailStatusFilterSchema = z.enum([
  "queued",
  "sending",
  "retrying",
  "sent",
  "failed",
  "active",
  "all",
]);
export type MailStatusFilter = z.infer<typeof MailStatusFilterSchema>;

const MailAttemptViewSchema = z.looseObject({
  attemptNumber: z.number().int().positive(),
  durationMs: z.number().int().nonnegative(),
  outcome: z.string(),
  smtpCode: z.number().int().nullable(),
  error: z.string().nullable(),
});

const MailMessageViewSchema = z.looseObject({
  id: z.string().min(1),
  clientId: z.string().min(1),
  protocol: z.string(),
  rfcMessageId: z.string(),
  fromHeader: z.string(),
  toHeader: z.string(),
  subject: z.string(),
  tag: z.string().nullable(),
  status: z.string(),
  attemptCount: z.number().int().nonnegative(),
  nextAttemptAt: z.string(),
  createdAt: z.string(),
  sentAt: z.string().nullable(),
  failedAt: z.string().nullable(),
  lastError: z.string().nullable(),
});
export type MailMessageSummary = z.infer<typeof MailMessageViewSchema>;

const MailMessageDetailViewSchema = MailMessageViewSchema.extend({
  attempts: z.array(MailAttemptViewSchema),
});
export type MailMessageDetail = z.infer<typeof MailMessageDetailViewSchema>;

const MailMessagesPageSchema = z.object({
  items: z.array(MailMessageViewSchema),
  total: z.number().int().nonnegative(),
});
export type MailMessagesResponse = z.infer<typeof MailMessagesPageSchema>;

const MailMessageActionSchema = z.object({
  message: MailMessageDetailViewSchema,
});
export type MailMutationResponse = z.infer<typeof MailMessageActionSchema>;

const TrpcStatusSchema = z.object({ httpStatus: z.number().optional() });

type MailListQuery = {
  status?: MailStatusFilter | undefined;
  clientId?: string | undefined;
  tag?: string | undefined;
  q?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
};

type MailAdminClientRouter = TRPCBuiltRouter<
  {
    ctx: object;
    meta: object;
    errorShape: TRPCDefaultErrorShape;
    transformer: false;
  },
  {
    messages: {
      list: TRPCQueryProcedure<{
        input: MailListQuery;
        output: unknown;
        meta: object;
      }>;
      get: TRPCQueryProcedure<{
        input: { id: string };
        output: unknown;
        meta: object;
      }>;
      retry: TRPCMutationProcedure<{
        input: { id: string };
        output: unknown;
        meta: object;
      }>;
      cancel: TRPCMutationProcedure<{
        input: { id: string; reason?: string | undefined };
        output: unknown;
        meta: object;
      }>;
    };
  }
> & { readonly __wireContract?: never };

const MAIL_TIMEOUT_MS = 15_000;

function mailClient(urlOverride?: string) {
  const origin = z
    .url()
    .parse(urlOverride ?? Bun.env["MAIL_URL"] ?? APP_HOSTS.mail)
    .replace(/\/$/u, "");
  return createTRPCClient<MailAdminClientRouter>({
    links: [
      httpLink({
        url: `${origin}/trpc`,
        fetch: timedFetch(MAIL_TIMEOUT_MS),
      }),
    ],
  });
}

function throwMailApiError(error: unknown): never {
  if (error instanceof TRPCClientError) {
    const data: unknown = error.data;
    const status = TrpcStatusSchema.safeParse(data).data?.httpStatus;
    throw new Error(
      `Mail API returned ${String(status ?? error.message)}: ${error.message}`,
      { cause: error },
    );
  }
  throw error;
}

export async function listMailMessages(
  input: MailListQuery,
  urlOverride?: string,
): Promise<MailMessagesResponse> {
  try {
    const raw = await mailClient(urlOverride).messages.list.query(input);
    return MailMessagesPageSchema.parse(raw);
  } catch (error) {
    throwMailApiError(error);
  }
}

export async function getMailMessage(
  id: string,
  urlOverride?: string,
): Promise<MailMessageDetail> {
  try {
    const raw = await mailClient(urlOverride).messages.get.query({ id });
    return MailMessageDetailViewSchema.parse(raw);
  } catch (error) {
    throwMailApiError(error);
  }
}

export async function retryMailMessage(
  id: string,
  urlOverride?: string,
): Promise<MailMutationResponse> {
  try {
    const raw = await mailClient(urlOverride).messages.retry.mutate({ id });
    return MailMessageActionSchema.parse(raw);
  } catch (error) {
    throwMailApiError(error);
  }
}

export async function cancelMailMessage(
  id: string,
  reason?: string,
  urlOverride?: string,
): Promise<MailMutationResponse> {
  try {
    const raw = await mailClient(urlOverride).messages.cancel.mutate({
      id,
      ...(reason === undefined ? {} : { reason }),
    });
    return MailMessageActionSchema.parse(raw);
  } catch (error) {
    throwMailApiError(error);
  }
}
