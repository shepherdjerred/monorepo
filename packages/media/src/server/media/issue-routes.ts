import type { Hono } from "hono";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import { parseInput, readJson } from "#server/validation.ts";
import {
  CreateMediaIssueRequestSchema,
  ListMediaIssuesQuerySchema,
  UpdateMediaIssueRequestSchema,
  type CreateMediaIssueRequest,
  type ListMediaIssuesQuery,
  type MediaIssueDetail,
  type MediaIssueListResponse,
  type MediaIssueSummary,
  type UpdateMediaIssueRequest,
} from "#shared/issues/contract.ts";

export type MediaIssuesPort = {
  createIssue: (
    actor: MediaActor,
    mediaId: string,
    input: CreateMediaIssueRequest,
  ) => Promise<MediaIssueSummary>;
  listIssues: (
    actor: MediaActor,
    query: ListMediaIssuesQuery,
  ) => Promise<MediaIssueListResponse>;
  getIssue: (actor: MediaActor, issueId: string) => Promise<MediaIssueDetail>;
  updateIssue: (
    actor: MediaActor,
    issueId: string,
    input: UpdateMediaIssueRequest,
  ) => Promise<MediaIssueDetail>;
};

function nonEmptyQuery(value: string | undefined): string | undefined {
  return value !== undefined && value.length > 0 ? value : undefined;
}

export function registerIssueRoutes(
  app: Hono<{ Variables: { actor: MediaActor; requestId: string } }>,
  port: MediaIssuesPort,
  mode: "read-only" | "read-write" = "read-write",
): void {
  function requireWritable(): void {
    if (mode === "read-only") {
      throw new MediaError(
        "legacy_issues_read_only",
        "Media reports now use Support. Refresh to continue.",
        409,
      );
    }
  }
  app.post("/api/v1/media/:id/issues", async (c) => {
    requireWritable();
    const input = parseInput(
      CreateMediaIssueRequestSchema,
      await readJson(c.req.raw),
    );
    return c.json(
      await port.createIssue(c.get("actor"), c.req.param("id"), input),
      201,
    );
  });

  app.get("/api/v1/issues", async (c) => {
    const query = parseInput(ListMediaIssuesQuerySchema, {
      state: nonEmptyQuery(c.req.query("state")),
      category: nonEmptyQuery(c.req.query("category")),
      mediaId: nonEmptyQuery(c.req.query("mediaId")),
      scope: nonEmptyQuery(c.req.query("scope")),
    });
    return c.json(await port.listIssues(c.get("actor"), query));
  });

  app.get("/api/v1/issues/:id", async (c) =>
    c.json(await port.getIssue(c.get("actor"), c.req.param("id"))),
  );

  app.patch("/api/v1/issues/:id", async (c) => {
    requireWritable();
    const input = parseInput(
      UpdateMediaIssueRequestSchema,
      await readJson(c.req.raw),
    );
    return c.json(
      await port.updateIssue(c.get("actor"), c.req.param("id"), input),
    );
  });
}
