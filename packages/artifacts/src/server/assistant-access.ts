import {
  machineToken,
  type IdentityScheme,
} from "@shepherdjerred/console-server";
import type { Actor } from "#shared/contract.ts";

/**
 * Iris runs on a tagged tailnet node, which has no Tailscale login. Its token
 * replaces the login and allows less: it reads, publishes and answers comments
 * as Iris, and cannot delete, archive or administer anything.
 */
const ASSISTANT_ID = "iris";

const ASSISTANT_PROCEDURES: ReadonlySet<string> = new Set([
  "boards.list",
  "boards.get",
  "artifacts.list",
  "artifacts.get",
  "artifacts.versions",
  "state.get",
  "threads.list",
  "threads.reply",
  "threads.resolve",
  "feedback.claim",
  "feedback.ack",
  "feedback.pending",
]);

const ASSISTANT_ROUTES: readonly RegExp[] = [
  /^POST \/api\/uploads$/u,
  /^PUT \/api\/uploads\/[^/]+\/blobs\/[^/]+$/u,
  /^POST \/api\/uploads\/[^/]+\/commit$/u,
  /^GET \/api\/feedback\/stream$/u,
  /^GET \/agent\/(?:index\.json|SKILL\.md|reference\/[^/]+)$/u,
];

/**
 * Whether the assistant's token covers a request. A batched tRPC path names
 * several procedures, matches none of these, and is refused.
 */
export function assistantMayCall(method: string, path: string): boolean {
  return path.startsWith("/trpc/")
    ? ASSISTANT_PROCEDURES.has(path.slice("/trpc/".length))
    : ASSISTANT_ROUTES.some((route) => route.test(`${method} ${path}`));
}

/** The token holder is Iris, whatever name its request gives. */
export function assistantActor(named: Actor): Actor {
  return { ...named, key: "iris:jobs", kind: "agent", name: "Iris" };
}

/** Checks the assistant's token; without one configured, every token is refused. */
export function assistantIdentity(token: string | undefined): IdentityScheme {
  return machineToken({
    credentials:
      token === undefined ? [] : [{ id: ASSISTANT_ID, token, scopes: [] }],
  });
}
