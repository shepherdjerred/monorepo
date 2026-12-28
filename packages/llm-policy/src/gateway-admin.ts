import { z } from "zod";

export type GatewayFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

type AdminRequest = {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Below `/admin/v1`, for example `/keys`. */
  readonly path: string;
  readonly body?: unknown;
};

/** The gateway's own refusal, so the caller can tell it from a lost answer. */
export class GatewayRejection extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "GatewayRejection";
    this.status = status;
  }
}

export type GatewayAdmin = {
  /** What the gateway's audit log calls this run. No other run has the same name. */
  readonly actor: string;
  /**
   * The response of a successful request. Any other status throws. A read that
   * finds the gateway busy is sent again a few times; a write never is.
   */
  readonly send: (request: AdminRequest) => Promise<Response>;
};

/** The gateway may let a read wait 15 seconds and then run for 30. */
const TIMEOUT_MS = 60_000;
const MAX_ERROR_LENGTH = 300;
const BUSY_RETRIES = 3;
const MAX_BUSY_WAIT_SECONDS = 30;

const RefusalSchema = z.object({ error: z.object({ code: z.string() }) });

/**
 * How long to wait before a read is sent again, or null when it must not be.
 * Only `busy` passes by itself: a query that timed out would take as long again.
 */
function busyWaitMs(response: Response, text: string): number | null {
  if (response.status !== 503) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  const refusal = RefusalSchema.safeParse(body);
  if (!refusal.success || refusal.data.error.code !== "busy") return null;
  const seconds = Number(response.headers.get("retry-after") ?? Number.NaN);
  const wait = Number.isFinite(seconds) && seconds > 0 ? seconds : 5;
  return Math.min(wait, MAX_BUSY_WAIT_SECONDS) * 1000;
}

/**
 * Decides where the admin token may go: returns the origin to send requests to,
 * or throws. Requests never go to `adminUrl` itself, so the check cannot be
 * skipped.
 */
export type TrustedOrigin = (adminUrl: string) => string;

/** Refuses an untrusted origin before it asks for the token, and on every request. */
export async function openGatewayAdmin(options: {
  readonly adminUrl: string;
  readonly trustedOrigin: TrustedOrigin;
  readonly token: () => Promise<string>;
  readonly fetchImpl?: GatewayFetch | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
}): Promise<GatewayAdmin> {
  options.trustedOrigin(options.adminUrl);
  const token = await options.token();
  const fetchImpl = options.fetchImpl ?? fetch;
  const actor = `toolkit-llm-keys/${crypto.randomUUID()}`;
  const sleep = options.sleep ?? Bun.sleep;
  const request = ({ method, path, body }: AdminRequest): Promise<Response> => {
    const origin = options.trustedOrigin(options.adminUrl);
    return fetchImpl(`${origin}/admin/v1${path}`, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${token}`,
        "x-llm-admin-actor": actor,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  };
  return {
    actor,
    send: async (input) => {
      for (let retries = 0; ; retries += 1) {
        const response = await request(input);
        if (response.ok) return response;
        const text = await response.text();
        const wait =
          input.method === "GET" && retries < BUSY_RETRIES
            ? busyWaitMs(response, text)
            : null;
        if (wait === null) {
          const detail = text.trim().slice(0, MAX_ERROR_LENGTH);
          throw new GatewayRejection(
            response.status,
            `llm-gateway answered ${String(response.status)} to ${input.method} ${input.path}: ${detail || response.statusText}`,
          );
        }
        await sleep(wait);
      }
    },
  };
}
