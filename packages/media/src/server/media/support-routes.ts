import type { Hono } from "hono";
import {
  RequestIdSchema,
  type RequesterCase,
  type WriteReceipt,
} from "@shepherdjerred/ops-model/support/contract.ts";
import type { MediaActor } from "#application/auth.ts";
import { requireOwner } from "#application/errors.ts";
import { parseInput, readJson } from "#server/validation.ts";
import {
  CreateMediaIssueRequestSchema,
  type CreateMediaIssueRequest,
  type IssueSnapshot,
} from "#shared/issues/contract.ts";
import { registerIssueRoutes, type MediaIssuesPort } from "./issue-routes.ts";

export type ReportSupportIssue = {
  readonly actor: MediaActor;
  readonly mediaId: string;
  readonly request: CreateMediaIssueRequest;
  readonly requestId: string;
};

export type MediaSupportIssuesPort = {
  readonly report: (input: ReportSupportIssue) => Promise<WriteReceipt>;
  readonly history: (actor: MediaActor) => Promise<RequesterCase[]>;
  readonly get: (actor: MediaActor, id: string) => Promise<RequesterCase>;
  readonly diagnostics: (
    actor: MediaActor,
    id: string,
  ) => Promise<IssueSnapshot>;
};

type IssuesApp = Hono<{ Variables: { actor: MediaActor; requestId: string } }>;

export function reporterProfile(
  actor: MediaActor,
  support: MediaSupportIssuesPort | undefined,
) {
  return support === undefined
    ? actor
    : { ...actor, issueWriter: "support" as const };
}

export function registerIssueWriterRoutes(
  app: IssuesApp,
  {
    issues,
    supportIssues,
  }: { issues?: MediaIssuesPort; supportIssues?: MediaSupportIssuesPort },
): void {
  if (issues !== undefined)
    registerIssueRoutes(
      app,
      issues,
      supportIssues === undefined ? "read-write" : "read-only",
    );
  if (supportIssues !== undefined)
    registerMediaSupportRoutes(app, supportIssues);
}

function registerMediaSupportRoutes(
  app: IssuesApp,
  support: MediaSupportIssuesPort,
): void {
  app.post("/api/v1/support/media/:id/reports", async (c) => {
    const requestId = parseInput(
      RequestIdSchema,
      c.req.header("Idempotency-Key"),
    );
    const request = parseInput(
      CreateMediaIssueRequestSchema,
      await readJson(c.req.raw),
    );
    return c.json(
      await support.report({
        actor: c.get("actor"),
        mediaId: c.req.param("id"),
        request,
        requestId,
      }),
      201,
    );
  });
  app.get("/api/v1/support/cases", async (c) =>
    c.json({ items: await support.history(c.get("actor")) }),
  );
  app.get("/api/v1/support/cases/:id", async (c) =>
    c.json(await support.get(c.get("actor"), c.req.param("id"))),
  );
  app.get("/api/v1/admin/support/diagnostics/:id", async (c) => {
    const actor = c.get("actor");
    requireOwner(actor);
    c.header("Cache-Control", "no-store");
    return c.json(await support.diagnostics(actor, c.req.param("id")));
  });
}
