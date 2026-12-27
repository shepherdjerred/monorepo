import { describe, expect, it } from "vitest";
import {
  eventLinks,
  eventOperation,
  eventRequestLine,
} from "#domain/event-context.ts";
import { normalizeSentryEventPayload } from "#domain/envelope-normalize.ts";
import { renderStacktraceMarkdown } from "#domain/stacktrace-markdown.ts";

const TRACE_ID = "abcdefabcdefabcdefabcdefabcdef12";

function linksOf(payload: Record<string, unknown>, projectSlug: string) {
  const event = normalizeSentryEventPayload({
    timestamp: "2026-12-25T12:00:00.000Z",
    ...payload,
  });
  return new Map(
    eventLinks(event, projectSlug).map((link) => [link.kind, link]),
  );
}

function panes(url: string | undefined): string {
  return new URL(url ?? "").searchParams.get("panes") ?? "";
}

const logs = (environment: string) =>
  panes(linksOf({ environment }, "scout-for-lol").get("logs")?.url);

const line = (payload: Record<string, unknown>) =>
  eventRequestLine(normalizeSentryEventPayload(payload));

const operation = (tags: Record<string, string>) =>
  eventOperation(normalizeSentryEventPayload({ tags }));

describe("event links", () => {
  it("links the trace, logs, Temporal run and build an event names", () => {
    const links = linksOf(
      {
        release: "1030800",
        server_name: "tracker-7d9c6b5f48-x2k9p",
        contexts: { trace: { trace_id: TRACE_ID } },
        tags: {
          workflowId: "ddns/sync",
          runId: "run-1",
          temporalNamespace: "dev",
        },
      },
      "tracker",
    );
    expect(panes(links.get("trace")?.url)).toContain(TRACE_ID);
    expect(panes(links.get("logs")?.url)).toContain(
      String.raw`{namespace=~\"tracker\", pod=\"tracker-7d9c6b5f48-x2k9p\"}`,
    );
    expect(links.get("temporal")?.url).toContain(
      "/namespaces/dev/workflows/ddns%2Fsync/run-1/history",
    );
    expect(links.get("release")).toMatchObject({
      label: "Woodpecker #30800",
      url: "https://woodpecker.sjer.red/repos/1/pipeline/30800",
    });
  });

  it("offers no link whose data is missing", () => {
    expect(
      linksOf({ release: "0.1.0", tags: { runId: "run-1" } }, "clauderon").size,
    ).toBe(0);
  });

  it("does not link a trace that only Sentry's own tracer knows", () => {
    const trace = { trace_id: TRACE_ID, origin: "manual", op: "default" };
    expect(linksOf({ contexts: { trace } }, "tracker").has("trace")).toBe(
      false,
    );
    expect(
      linksOf({ contexts: { trace: { trace_id: "nope" } } }, "tracker").has(
        "trace",
      ),
    ).toBe(false);
  });

  it("reads the logs of the event's own stage", () => {
    expect(logs("beta")).toContain(String.raw`namespace=~\"scout-beta\"`);
    expect(logs("production")).toContain(String.raw`namespace=~\"scout-prod\"`);
    expect(logs("test")).toContain(
      String.raw`namespace=~\"scout-beta|scout-prod\"`,
    );
  });

  it("does not treat a host outside the cluster as a pod", () => {
    const { url } = linksOf({ server_name: "macbook.local" }, "tracker").get(
      "logs",
    ) ?? { url: undefined };
    expect(panes(url)).not.toContain("pod=");
  });
});

describe("what was running", () => {
  it("prefers the route tag and falls back to the request URL", () => {
    const request = { method: "GET", url: "https://a.test/issues/7?token=x" };
    expect(line({ request })).toBe("GET /issues/7");
    expect(line({ request, tags: { route: "/issues/:id" } })).toBe(
      "GET /issues/:id",
    );
    expect(line({ tags: { route: "/home" } })).toBe("/home");
    expect(line({ tags: { method: "GET" } })).toBeNull();
  });

  it("names the most specific operation", () => {
    expect(operation({ component: "bridge", operation: "sync" })).toBe("sync");
    expect(operation({ component: "bridge", activityType: "poll" })).toBe(
      "poll",
    );
    expect(operation({ component: "bridge" })).toBe("bridge");
    expect(operation({ operation: " " })).toBeNull();
  });

  it("renders the cause chain from the thrown error down", () => {
    const markdown = renderStacktraceMarkdown(
      normalizeSentryEventPayload({
        tags: { method: "POST", route: "/save", operation: "save" },
        exception: {
          values: [
            { type: "RootError", value: "disk full" },
            { type: "MiddleError", value: "write failed" },
            { type: "SaveError", value: "could not save" },
          ],
        },
      }),
    );
    expect(markdown.match(/^## .*Error.*$/gmu)).toEqual([
      "## SaveError: could not save",
      "## Caused by: MiddleError: write failed",
      "## Caused by: RootError: disk full",
    ]);
    expect(markdown).toContain("request: `POST /save` | operation: `save`");
  });
});
