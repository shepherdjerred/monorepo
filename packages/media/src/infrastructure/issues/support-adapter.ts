import {
  createConsoleClient,
  type ConsoleClientOptions,
} from "@shepherdjerred/console-server/caller";
import {
  AdapterCaseSchema,
  InboundSchema,
  RequesterHistorySchema,
  RequestIdSchema,
  type Environment,
  type RequesterCase,
  type WriteReceipt,
} from "@shepherdjerred/support/contract";
import type { AppRouter } from "@shepherdjerred/support/router";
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
  "title" | "seasonNumber" | "episodeNumber"
>;

type ReportInput = {
  readonly actor: MediaActor;
  readonly target: MediaReportTarget;
  readonly request: CreateMediaIssueRequest;
  readonly requestId: string;
};

type MediaSupportAdapterOptions = Omit<ConsoleClientOptions, "token"> & {
  readonly environment: Environment;
  readonly token: string;
};

const FailureSchema = z.object({
  data: z.object({ code: z.string() }),
});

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
  operation: () => Promise<Result>,
): Promise<Result> {
  try {
    return await operation();
  } catch (error) {
    throw translateFailure(error);
  }
}

function reportEpisode(
  target: MediaReportTarget,
  request: CreateMediaIssueRequest,
) {
  const season = request.seasonNumber ?? target.seasonNumber;
  const episode = request.episodeNumber ?? target.episodeNumber;
  return [
    season === null ? undefined : `Season ${String(season)}`,
    episode === null ? undefined : `episode ${String(episode)}`,
  ]
    .filter((segment) => segment !== undefined)
    .join(", ");
}

function scope(environment: Environment, actor: MediaActor) {
  return {
    product: "media",
    channel: "media",
    environment,
    requesterId: actor.id,
  } as const;
}

function reportPayload(
  environment: Environment,
  { actor, target, request, requestId }: ReportInput,
) {
  const id = RequestIdSchema.safeParse(requestId);
  if (!id.success) {
    throw new MediaError(
      "invalid_support_request_id",
      "A valid idempotency key is required",
      422,
    );
  }
  const event = JSON.stringify([actor.id, id.data]);
  const category = ISSUE_CATEGORY_INFO[request.category].label;
  const episode = reportEpisode(target, request);
  return InboundSchema.parse({
    ...scope(environment, actor),
    kind: "bug",
    title: `${category} · ${target.title}`.slice(0, 120).trimEnd(),
    body: request.description,
    requester: actor.displayName.slice(0, 120),
    eventId: event,
    conversationId: event,
    context: {
      title: target.title.slice(0, 240),
      category,
      ...(episode === "" ? {} : { episode }),
    },
  });
}

/**
 * Transport for authenticated Media requesters. Callers supply the actor
 * obtained from Media auth and a title resolved by the Media catalog.
 * The product context is assembled explicitly so repair snapshots and
 * credentials cannot cross the Support boundary.
 *
 * RequesterCase is the Support conversation, not MediaIssueDetail. Title-page
 * links and legacy issue status/history remain backed by Media until its case
 * ID and catalog identity can be carried through migration.
 */
export function createMediaSupportAdapter({
  environment,
  ...options
}: MediaSupportAdapterOptions) {
  const client = createConsoleClient<AppRouter>(options);
  return {
    async report(input: ReportInput): Promise<WriteReceipt> {
      const payload = reportPayload(environment, input);
      const receipt = await supportCall(async () =>
        client.adapters.ingest.mutate(payload),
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
      return supportCall(async () => client.adapters.history.query(input));
    },
    async get(actor: MediaActor, id: string): Promise<RequesterCase> {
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
      return supportCall(async () => client.adapters.get.query(input.data));
    },
  };
}
