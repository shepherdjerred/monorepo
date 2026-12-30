import type { ConsoleEnv } from "@shepherdjerred/console-server";
import type { Context, Hono } from "hono";
import type { z } from "zod";
import { constantTimeStringEquals } from "#infrastructure/repository-helpers.ts";
import {
  AdminOperationError,
  linkTrackerIssue,
  requireTrackerClient,
  updateIssueState,
  type AdminApiDeps,
  type AdminFailureKind,
} from "#server/admin-operations.ts";
import { registerVerificationRoutes } from "#server/verification-routes.ts";
import {
  BulkUpdateIssuesInputSchema,
  CreateProjectInputSchema,
  CreateReleaseInputSchema,
  CreateTrackerIssueInputSchema,
  EventListQuerySchema,
  IssueListQuerySchema,
  RetentionPolicyInputSchema,
  UpdateIssueStateInputSchema,
  UpdateProjectInputSchema,
  type Viewer,
} from "#shared/contract.ts";

type AdminContext = Context<ConsoleEnv>;

export function headerOrNull(value: string | undefined): string | null {
  if (value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function extractViewer(c: AdminContext): Viewer {
  return {
    login: headerOrNull(c.req.header("Tailscale-User-Login")),
    displayName: headerOrNull(c.req.header("Tailscale-User-Name")),
  };
}

function isAuthorizedMutation(
  c: AdminContext,
  machineToken: string | undefined,
): boolean {
  if (machineToken === undefined) {
    return true;
  }
  const tailscaleLogin = headerOrNull(c.req.header("Tailscale-User-Login"));
  if (tailscaleLogin !== null) {
    return true;
  }
  const authHeader = c.req.header("Authorization") ?? "";
  if (authHeader.startsWith("Bearer ")) {
    const provided = authHeader.slice("Bearer ".length).trim();
    return (
      provided.length > 0 && constantTimeStringEquals(provided, machineToken)
    );
  }
  return false;
}

async function parseJsonBody<T>(
  c: AdminContext,
  schema: z.ZodType<T>,
): Promise<
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly response: Response }
> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return {
      ok: false,
      response: c.json({ error: "Request body must be valid JSON." }, 400),
    };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const message = parsed.error.issues.map((i) => i.message).join("; ");
    return {
      ok: false,
      response: c.json(
        { error: message.length > 0 ? message : "Invalid request payload." },
        400,
      ),
    };
  }
  return { ok: true, data: parsed.data };
}

const FAILURE_STATUS = {
  not_found: 404,
  conflict: 409,
  forbidden: 403,
  unavailable: 503,
  invalid: 400,
} as const satisfies Record<AdminFailureKind, number>;

/** Answers an admin operation's refusal as the REST API always has. */
function failureResponse(c: AdminContext, error: unknown): Response {
  if (!(error instanceof AdminOperationError)) {
    throw error;
  }
  return c.json(
    error.current === undefined
      ? { error: error.message }
      : { error: error.message, current: error.current },
    FAILURE_STATUS[error.kind],
  );
}

async function handleRunRetention(
  c: AdminContext,
  deps: AdminApiDeps,
): Promise<Response> {
  if (!isAuthorizedMutation(c, deps.machineToken)) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  let rawBody: unknown = {};
  if (c.req.header("Content-Length") !== "0") {
    const text = await c.req.text();
    if (text.trim().length > 0) {
      try {
        rawBody = JSON.parse(text);
      } catch {
        return c.json({ error: "Request body must be valid JSON." }, 400);
      }
    }
  }
  const parsed = RetentionPolicyInputSchema.safeParse(rawBody);
  if (!parsed.success) {
    const message = parsed.error.issues.map((i) => i.message).join("; ");
    return c.json(
      {
        error:
          message.length > 0 ? message : "Invalid retention policy payload.",
      },
      400,
    );
  }
  return c.json(await deps.repo.runRetention(parsed.data), 200);
}

/**
 * `/api/v1/*` as REST. The browser and `toolkit errors` now call the tRPC
 * procedures in `trpc-router.ts`; these stay, unchanged, for the callers the
 * README lists until their request count is zero (serve both, move callers,
 * then delete).
 */
export function registerAdminApiRoutes(
  app: Hono<ConsoleEnv>,
  deps: AdminApiDeps,
): void {
  app.get("/api/v1/overview", async (c) => {
    const overview = await deps.repo.getOverview(extractViewer(c));
    return c.json(overview, 200);
  });

  app.get("/api/v1/ops-summary", async (c) => {
    const summary = await deps.repo.getOpsSummary();
    return c.json(summary, 200);
  });

  app.get("/api/v1/projects", async (c) => {
    const items = await deps.repo.listProjects();
    return c.json({ items }, 200);
  });

  app.get("/api/v1/projects/:idOrSlug", async (c) => {
    const project = await deps.repo.getProject(c.req.param("idOrSlug"));
    return project === null
      ? c.json({ error: "Project not found." }, 404)
      : c.json(project, 200);
  });

  app.post("/api/v1/projects", async (c) => {
    if (!isAuthorizedMutation(c, deps.machineToken)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const body = await parseJsonBody(c, CreateProjectInputSchema);
    if (!body.ok) {
      return body.response;
    }
    const created = await deps.repo.createProject(body.data);
    return c.json(created, 201);
  });

  app.patch("/api/v1/projects/:idOrSlug", async (c) => {
    if (!isAuthorizedMutation(c, deps.machineToken)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const body = await parseJsonBody(c, UpdateProjectInputSchema);
    if (!body.ok) {
      return body.response;
    }
    const updated = await deps.repo.updateProject(
      c.req.param("idOrSlug"),
      body.data,
    );
    return updated === null
      ? c.json({ error: "Project not found." }, 404)
      : c.json(updated, 200);
  });

  app.get("/api/v1/issues", async (c) => {
    const parsedQuery = IssueListQuerySchema.safeParse(c.req.query());
    if (!parsedQuery.success) {
      return c.json({ error: "Invalid issue query parameters." }, 400);
    }
    const response = await deps.repo.listIssues(parsedQuery.data);
    return c.json(response, 200);
  });

  app.post("/api/v1/issues/bulk-update", async (c) => {
    if (!isAuthorizedMutation(c, deps.machineToken)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const body = await parseJsonBody(c, BulkUpdateIssuesInputSchema);
    if (!body.ok) {
      return body.response;
    }
    const result = await deps.repo.bulkUpdateIssues(body.data);
    return c.json(result, 200);
  });

  app.get("/api/v1/issues/:id", async (c) => {
    const detail = await deps.repo.getIssue(c.req.param("id"));
    return detail === null
      ? c.json({ error: "Issue not found." }, 404)
      : c.json(detail, 200);
  });

  app.patch("/api/v1/issues/:id", async (c) => {
    if (!isAuthorizedMutation(c, deps.machineToken)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const body = await parseJsonBody(c, UpdateIssueStateInputSchema);
    if (!body.ok) {
      return body.response;
    }
    try {
      const detail = await updateIssueState(deps, c.req.param("id"), body.data);
      return c.json(detail, 200);
    } catch (error) {
      return failureResponse(c, error);
    }
  });

  app.post("/api/v1/issues/:id/tracker-issue", async (c) => {
    if (!isAuthorizedMutation(c, deps.machineToken)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    let trackerClient;
    try {
      trackerClient = await requireTrackerClient(deps);
    } catch (error) {
      return failureResponse(c, error);
    }

    let rawBody: unknown = {};
    const contentLength = c.req.header("Content-Length");
    if (contentLength !== "0") {
      try {
        rawBody = await c.req.json();
      } catch {
        rawBody = {};
      }
    }
    const parsedBody = CreateTrackerIssueInputSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return c.json({ error: "Invalid Tracker issue request." }, 400);
    }

    try {
      const linked = await linkTrackerIssue(
        deps,
        trackerClient,
        c.req.param("id"),
        parsedBody.data,
      );
      return c.json(linked, linked.created ? 201 : 200);
    } catch (error) {
      return failureResponse(c, error);
    }
  });

  app.get("/api/v1/issues/:id/events", async (c) => {
    const parsedQuery = EventListQuerySchema.safeParse(c.req.query());
    if (!parsedQuery.success) {
      return c.json({ error: "Invalid event pagination parameters." }, 400);
    }
    const events = await deps.repo.listEvents(
      c.req.param("id"),
      parsedQuery.data,
    );
    return events === null
      ? c.json({ error: "Issue not found." }, 404)
      : c.json(events, 200);
  });

  app.get("/api/v1/events/:id", async (c) => {
    const detail = await deps.repo.getEvent(c.req.param("id"));
    return detail === null
      ? c.json({ error: "Event not found." }, 404)
      : c.json(detail, 200);
  });

  app.get("/api/v1/events/:id/stacktrace", async (c) => {
    const detail = await deps.repo.getEvent(c.req.param("id"));
    if (detail === null) {
      return c.json({ error: "Event not found." }, 404);
    }
    const formatQuery = c.req.query("format")?.trim().toLowerCase();
    const acceptHeader = (c.req.header("Accept") ?? "").toLowerCase();
    if (
      formatQuery === "json" ||
      (formatQuery !== "markdown" && acceptHeader.includes("application/json"))
    ) {
      return c.json(
        {
          id: detail.id,
          eventId: detail.eventId,
          issueId: detail.issueId,
          stacktraceMd: detail.stacktraceMd,
        },
        200,
      );
    }
    return c.body(detail.stacktraceMd, 200, {
      "Content-Type": "text/markdown; charset=utf-8",
    });
  });

  app.get("/api/v1/releases", async (c) => {
    const projectFilter = c.req.query("project")?.trim();
    const releases = await deps.repo.listReleases(
      projectFilter !== undefined && projectFilter.length > 0
        ? projectFilter
        : undefined,
    );
    return c.json(releases, 200);
  });

  app.post("/api/v1/releases", async (c) => {
    if (!isAuthorizedMutation(c, deps.machineToken)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const body = await parseJsonBody(c, CreateReleaseInputSchema);
    if (!body.ok) {
      return body.response;
    }
    const created = await deps.repo.createRelease(body.data);
    return created === null
      ? c.json({ error: "Project not found." }, 404)
      : c.json(created, 201);
  });

  app.post("/api/v1/retention/run", (c) => handleRunRetention(c, deps));

  registerVerificationRoutes(app, deps, {
    isAuthorizedMutation,
    parseJsonBody,
  });
}
