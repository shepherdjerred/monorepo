import {
  supportAdapterClient,
  type SupportAdapterClientOptions,
} from "@shepherdjerred/ops-clients/support/client.ts";
import {
  AdapterCaseSchema,
  CaseIdSchema,
  CaseRefSchema,
  InboundSchema,
  RequesterCaseSchema,
  RequesterHistorySchema,
  RevisionSchema,
  type Environment,
  type Inbound,
  type RequesterCase,
  type WriteReceipt,
} from "@shepherdjerred/ops-model/support/contract.ts";
import {
  MediaReceiptLookupSchema,
  mediaSourceEventId,
} from "@shepherdjerred/ops-model/support/media.ts";
import { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import { ISSUE_CATEGORY_INFO } from "#domain/issues/state-machine.ts";
import type {
  CreateMediaIssueRequest,
  IssueSnapshot,
} from "#shared/issues/contract.ts";

type MediaReportTarget = Pick<
  IssueSnapshot["target"],
  "mediaId" | "title" | "seasonNumber" | "episodeNumber"
>;

type ReportInput = {
  readonly actor: MediaActor;
  readonly target: MediaReportTarget;
  readonly request: CreateMediaIssueRequest;
  readonly requestId: string;
  readonly diagnosticRef: string;
};

type MediaSupportAdapterOptions = SupportAdapterClientOptions & {
  readonly environment: Environment;
};

const FailureSchema = z.object({
  data: z.object({ code: z.string() }),
});

const IngressResultSchema = z.union([
  z.object({ id: CaseIdSchema, revision: RevisionSchema }),
  z.object({ deleted: z.literal(true) }),
]);

const RequesterCasesSchema = z.array(RequesterCaseSchema);

function translateFailure(error: unknown): MediaError {
  const code = FailureSchema.safeParse(error).data?.data.code ?? "UNAVAILABLE";
  switch (code) {
    case "NOT_FOUND":
      return new MediaError(
        "support_case_not_found",
        "Support case not found",
        404,
      );
    case "CONFLICT":
      return new MediaError(
        "support_report_conflict",
        "This submission already belongs to a different report",
        409,
      );
    case "BAD_REQUEST":
      return new MediaError(
        "invalid_support_report",
        "Check the support report fields",
        422,
      );
    case "TOO_MANY_REQUESTS":
      return new MediaError(
        "support_rate_limited",
        "Wait before submitting again",
        429,
      );
    default:
      return new MediaError(
        "support_unavailable",
        "Support could not confirm the request. Try again.",
        503,
      );
  }
}

async function supportCall<Result>(
  schema: z.ZodType<Result>,
  operation: () => Promise<unknown>,
): Promise<Result> {
  try {
    return schema.parse(await operation());
  } catch (error) {
    throw translateFailure(error);
  }
}

function reportEpisodeContext(
  target: MediaReportTarget,
  request: CreateMediaIssueRequest,
) {
  const season = request.seasonNumber ?? target.seasonNumber;
  const episode = request.episodeNumber ?? target.episodeNumber;
  const label = [
    season === null ? undefined : `Season ${String(season)}`,
    episode === null ? undefined : `episode ${String(episode)}`,
  ]
    .filter((segment) => segment !== undefined)
    .join(", ");
  return label === "" ? {} : { episode: label };
}

function scope(environment: Environment, actor: Pick<MediaActor, "id">) {
  return {
    product: "media",
    channel: "media",
    environment,
    requesterId: actor.id,
  } as const;
}

function reportPayload(
  environment: Environment,
  { actor, target, request, requestId, diagnosticRef }: ReportInput,
): Inbound {
  const event = mediaSourceEventId(actor.id, requestId);
  const category = ISSUE_CATEGORY_INFO[request.category].label;
  return InboundSchema.parse({
    ...scope(environment, actor),
    kind: "bug",
    title: `${category} · ${target.title}`.slice(0, 120).trimEnd(),
    body: request.description,
    requester: actor.displayName.slice(0, 120),
    eventId: event,
    conversationId: event,
    context: {
      mediaId: target.mediaId,
      title: target.title.slice(0, 240),
      category,
      diagnosticRef,
      ...reportEpisodeContext(target, request),
    },
  });
}

/**
 * Transport for authenticated Media requesters. Callers supply the actor
 * obtained from Media auth and a title resolved by the Media catalog.
 * The product context is assembled explicitly so repair snapshots and
 * credentials cannot cross the Support boundary.
 *
 * The requester projection includes the case conversation and catalog
 * reference. Legacy issue history stays in Media.
 */
export function createMediaSupportAdapter({
  environment,
  ...options
}: MediaSupportAdapterOptions) {
  const client = supportAdapterClient(options);
  return {
    prepareReport: (input: ReportInput) => reportPayload(environment, input),
    async ingest(payload: Inbound): Promise<WriteReceipt> {
      const receipt = await supportCall(IngressResultSchema, () =>
        client.ingest.mutate(payload),
      );
      if ("deleted" in receipt) {
        throw new MediaError(
          "support_case_deleted",
          "The original Support case was deleted",
          409,
        );
      }
      return receipt;
    },
    async history(actor: MediaActor): Promise<RequesterCase[]> {
      const input = RequesterHistorySchema.parse(scope(environment, actor));
      return supportCall(RequesterCasesSchema, () =>
        client.history.query(input),
      );
    },
    async findReceipt(requesterId: string, requestId: string) {
      const input = MediaReceiptLookupSchema.parse({
        environment,
        requesterId,
        requestId,
      });
      return supportCall(CaseRefSchema.nullable(), () =>
        client.mediaReceipt.query(input),
      );
    },
    async get(
      actor: Pick<MediaActor, "id">,
      id: string,
    ): Promise<RequesterCase> {
      const input = AdapterCaseSchema.safeParse({
        ...scope(environment, actor),
        id,
      });
      if (!input.success) {
        throw new MediaError(
          "support_case_not_found",
          "Support case not found",
          404,
        );
      }
      return supportCall(RequesterCaseSchema, () =>
        client.get.query(input.data),
      );
    },
  };
}
