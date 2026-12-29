import type { Context } from "hono";
import { matchedRoutes } from "hono/route";
import { z } from "zod";

/** Longer than this and a section of a page visibly hangs. */
const SLOW_MS = 3000;

type Outcome = "ok" | "slow" | "failed" | "refused";
type RouteCounts = Record<Outcome, number> & { milliseconds: number };
type RequestLog = (entry: Record<string, string | number>) => void;

function isApiRoute(path: string): boolean {
  return path.startsWith("/api/") && !path.includes("*");
}

/**
 * How each API route answers: counters for alerts, and one log line per failed
 * or slow request. Labels are route patterns, so an id never becomes a label.
 */
export class RequestTelemetry {
  private readonly routes = new Map<string, RouteCounts>();

  constructor(
    private readonly log: RequestLog,
    private readonly clock: () => number = () => performance.now(),
  ) {}

  /** Start every route at zero, so its first failure already counts as a rise. */
  register(routes: readonly { method: string; path: string }[]): void {
    for (const { method, path } of routes)
      if (method !== "ALL" && isApiRoute(path)) this.counts(method, path);
  }

  start(c: Context, requestId: string): () => void {
    const began = this.clock();
    return () => {
      const route = matchedRoutes(c).findLast(({ path }) => isApiRoute(path));
      if (route === undefined) return;
      const { status } = c.res;
      const milliseconds = Math.round(this.clock() - began);
      const outcome: Outcome =
        status >= 500
          ? "failed"
          : status === 403 || status === 429
            ? "refused"
            : milliseconds > SLOW_MS
              ? "slow"
              : "ok";
      const counts = this.counts(c.req.method, route.path);
      counts[outcome] += 1;
      counts.milliseconds += milliseconds;
      if (outcome === "ok") return;
      const event =
        outcome === "slow"
          ? "media_request_slow"
          : outcome === "refused"
            ? "media_request_refused"
            : "media_request_answered_error";
      this.log({
        event,
        requestId,
        method: c.req.method,
        route: route.path,
        status,
        milliseconds,
      });
    };
  }

  render(): string {
    const requests: string[] = [];
    const seconds: string[] = [];
    for (const [labels, counts] of this.routes) {
      for (const outcome of ["ok", "slow", "failed", "refused"] as const)
        requests.push(
          `media_http_requests_total{${labels},outcome="${outcome}"} ${String(counts[outcome])}`,
        );
      seconds.push(
        `media_http_request_seconds_total{${labels}} ${String(counts.milliseconds / 1000)}`,
      );
    }
    return [
      "# TYPE media_http_requests_total counter",
      ...requests,
      "# TYPE media_http_request_seconds_total counter",
      ...seconds,
      "",
    ].join("\n");
  }

  private counts(method: string, path: string): RouteCounts {
    const labels = `method="${method}",route="${path}"`;
    let counts = this.routes.get(labels);
    if (counts === undefined) {
      counts = { ok: 0, slow: 0, failed: 0, refused: 0, milliseconds: 0 };
      this.routes.set(labels, counts);
    }
    return counts;
  }
}

const CodeSchema = z.object({ code: z.string().regex(/^[\w.-]{1,40}$/u) });

/**
 * What an unexpected error was, without its message: a message can quote a
 * query, a title or a credential. A broken contract names the field, never
 * the value.
 */
export function errorFacts(error: Error): Record<string, string> {
  const code = CodeSchema.safeParse(error);
  const frames = (error.stack ?? "")
    .split("\n")
    .flatMap((line) => /packages\/media\/(src\/[^)\s]+)/u.exec(line)?.[1] ?? [])
    .slice(0, 4);
  return {
    error: error.name,
    ...(code.success ? { code: code.data.code } : {}),
    ...(error instanceof z.ZodError
      ? {
          fields: error.issues
            .slice(0, 5)
            .map((issue) => `${issue.path.join(".")}: ${issue.code}`)
            .join(", "),
        }
      : {}),
    ...(frames.length === 0 ? {} : { at: frames.join(" < ") }),
  };
}
