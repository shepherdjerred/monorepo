import { hostname } from "node:os";
import {
  buildAgentEnvelope,
  detectNativeSession,
} from "@shepherdjerred/agent-identity/detect";
import {
  AGENT_IDENTITY_HEADER,
  encodeAgentIdentityHeader,
} from "@shepherdjerred/agent-identity/schema";
import {
  createConsoleClient,
  type ConsoleClientOptions,
} from "@shepherdjerred/console-server/caller";
import type { AppRouter } from "@shepherdjerred/support/router";
import { isTRPCClientError, type TRPCClient } from "@trpc/client";
import { z } from "zod";

const DEFAULT_URL = "https://support.tailnet-1a49.ts.net";
const FailureSchema = z.object({ code: z.string(), httpStatus: z.number() });

export function supportBaseUrl(override?: string): string {
  const url = URL.parse(override ?? DEFAULT_URL);
  if (
    url === null ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.search.length > 0 ||
    url.hash.length > 0
  ) {
    throw new Error(
      "Support URL must be an HTTP(S) base URL without credentials, query, or fragment",
    );
  }
  return url.href.replace(/\/+$/u, "");
}

type SupportEnvironment = Readonly<Record<string, string | undefined>>;

function attribution(
  required: boolean,
  env: SupportEnvironment,
): string | undefined {
  const native = detectNativeSession(env);
  const configuredKind = env["AGENT_KIND"];
  const kind =
    configuredKind === "" || configuredKind === undefined
      ? env["TRACKER_ACTOR_KIND"]
      : configuredKind;
  if (native === null && kind !== "agent" && kind !== "runner") {
    if (!required) return undefined;
    throw new Error(
      "Support case changes require a native agent session or AGENT_KEY and AGENT_KIND (agent or runner).",
    );
  }
  const {
    key,
    kind: actorKind,
    name,
    metadata,
  } = buildAgentEnvelope({
    env,
    context: {
      interactive: false,
      name: "Support Toolkit",
      cwd: process.cwd(),
      hostname: hostname(),
    },
  });
  if (actorKind !== "agent" && actorKind !== "runner") {
    throw new Error("Support Toolkit accepts agent or runner attribution.");
  }
  return encodeAgentIdentityHeader({
    key,
    kind: actorKind,
    name,
    metadata: {
      harness: metadata.harness,
      sessionId: metadata.sessionId,
    },
  });
}

class SupportTransportError extends Error {}

async function fetchSupport(url: string | Request | URL, init?: RequestInit) {
  try {
    return await fetch(url, { ...init, redirect: "error" });
  } catch {
    const deadline: unknown = init?.signal?.reason;
    const timedOut =
      deadline instanceof Error && deadline.name === "TimeoutError";
    throw new SupportTransportError(
      timedOut
        ? "Support request timed out."
        : "Could not reach the Support API.",
    );
  }
}

type SupportClientOptions = {
  readonly baseUrl: string;
  readonly token: string;
  readonly write: boolean;
  readonly env: SupportEnvironment;
};

export function supportClient({
  baseUrl,
  token,
  write,
  env,
}: SupportClientOptions): TRPCClient<AppRouter> {
  const actor = attribution(write, env);
  return createConsoleClient<AppRouter>({
    url: baseUrl,
    token,
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      if (actor !== undefined) headers.set(AGENT_IDENTITY_HEADER, actor);
      return fetchSupport(input, { ...init, headers });
    },
  });
}

export type SupportAdapterClientOptions = Omit<
  ConsoleClientOptions,
  "token" | "endpoint"
> & {
  readonly token: string;
};

export function supportAdapterClient(options: SupportAdapterClientOptions) {
  return createConsoleClient<AppRouter>({
    ...options,
    url: supportBaseUrl(options.url),
    fetch: options.fetch ?? fetchSupport,
  }).adapters;
}

export function supportApiError(error: unknown): Error {
  if (!isTRPCClientError(error)) return new Error("Support request failed.");
  if (error.cause instanceof SupportTransportError) {
    return new Error(error.cause.message);
  }
  const data: unknown = error.data;
  const failure = FailureSchema.safeParse(data).data;
  if (failure === undefined) {
    return new Error("Support API returned an invalid response.");
  }
  switch (failure.code) {
    case "UNAUTHORIZED":
    case "FORBIDDEN":
      return new Error(
        "Support API denied access. Check toolkit support whoami.",
      );
    case "NOT_FOUND":
      return new Error("Support case or procedure not found.");
    case "CONFLICT":
      return new Error(
        "Support revision or request ID conflict. Read the latest case and check the requested change before retrying.",
      );
    case "BAD_REQUEST":
      return new Error("Support API rejected the request.");
    case "TIMEOUT":
      return new Error("Support request timed out.");
    default:
      return new Error(
        `Support API request failed (HTTP ${String(failure.httpStatus)}).`,
      );
  }
}

export function withSupportReviewUrl<T extends { id: string }>(
  record: T,
  baseUrl: string,
): T & { reviewUrl: string } {
  const url = new URL(`${baseUrl}/`);
  url.searchParams.set("case", record.id);
  return { ...record, reviewUrl: url.href };
}

export function withSupportReviewPage<
  T extends { items: readonly { id: string }[] },
>(page: T, baseUrl: string) {
  return {
    ...page,
    items: page.items.map((item) => withSupportReviewUrl(item, baseUrl)),
  };
}
