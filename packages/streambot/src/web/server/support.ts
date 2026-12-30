import { createConsoleClient } from "@shepherdjerred/console-server/caller";
import type { AppRouter } from "@shepherdjerred/support/router";
import {
  ReportSchema,
  type ReportHistory,
} from "@shepherdjerred/streambot/web/shared/support.ts";
import type { Config } from "@shepherdjerred/streambot/config/schema.ts";
import { z } from "zod";
import { readRequestInput, WebError } from "./errors.ts";
import type { WebSession } from "./session-store.ts";

const scope = {
  product: "streambot",
  environment: "prod",
  channel: "streambot-web",
} as const;
type SupportAdapter = Pick<
  ReturnType<typeof createConsoleClient<AppRouter>>["adapters"],
  "ingest" | "history"
>;

export type WebSupport = {
  readonly submit: (
    request: Request,
    session: WebSession,
  ) => Promise<{ id: string }>;
  readonly history: (
    request: Request,
    session: WebSession,
  ) => Promise<ReportHistory>;
};
const ConflictSchema = z.object({
  data: z.object({ code: z.literal("CONFLICT") }),
});

function requesterId(session: WebSession): string {
  return "discord:" + session.identity.userId;
}

async function requestSupport<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (ConflictSchema.safeParse(error).success) {
      throw new WebError(
        409,
        "invalid_request",
        "This report changed after it was submitted. Refresh your case history.",
      );
    }
    // Support errors can carry private response data. Return only a bounded message.
    throw new WebError(
      503,
      "unavailable",
      "Support is temporarily unavailable. Try again shortly.",
    );
  }
}

function supportRoutes(adapter: SupportAdapter): WebSupport {
  return {
    async submit(request, session) {
      const report = await readRequestInput(ReportSchema, request);
      const requester = requesterId(session);
      const id = `streambot:${requester}:${report.requestId}`;
      const playback = report.playback;
      const receipt = await requestSupport(() =>
        adapter.ingest.mutate(
          {
            ...scope,
            requesterId: requester,
            requester: session.identity.username,
            title: report.title,
            body: report.body,
            kind: report.kind,
            eventId: id,
            conversationId: id,
            context:
              playback === undefined
                ? {}
                : {
                    session: playback.session,
                    ...(playback.position === undefined
                      ? {}
                      : { position: String(playback.position) + "s" }),
                  },
          },
          { signal: request.signal },
        ),
      );
      if ("deleted" in receipt)
        throw new WebError(
          410,
          "not_found",
          "This case was deleted. Submit a new report if you still need help.",
        );
      return { id: receipt.id };
    },
    async history(request, session) {
      const cases = await requestSupport(() =>
        adapter.history.query(
          { ...scope, requesterId: requesterId(session) },
          { signal: request.signal },
        ),
      );
      return cases.map(({ id, title, state, createdAt, messages }) => ({
        id,
        title,
        state,
        createdAt,
        messages: messages.map(
          ({ id: messageId, kind, body, createdAt: sentAt }) => ({
            id: messageId,
            kind,
            body,
            createdAt: sentAt,
          }),
        ),
      }));
    },
  };
}

export async function supportResponse(
  support: WebSupport | undefined,
  request: Request,
  session: WebSession,
): Promise<Response> {
  if (support === undefined)
    throw new WebError(404, "not_found", "Support is unavailable.");
  if (request.method === "GET")
    return Response.json(await support.history(request, session));
  if (request.method === "POST")
    return Response.json(await support.submit(request, session), {
      status: 201,
    });
  throw new WebError(405, "method", "This method is not supported.");
}

export function createWebSupport(
  config: NonNullable<Config["support"]>,
): WebSupport {
  const client = createConsoleClient<AppRouter>({
    ...config,
    timeoutMs: 10_000,
    fetch: (input, init) => fetch(input, { ...init, redirect: "error" }),
  });
  return supportRoutes(client.adapters);
}
