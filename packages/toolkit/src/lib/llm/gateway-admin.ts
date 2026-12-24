import { assertTrustedGatewayOrigin } from "./gateway-origin.ts";
import { DEFAULT_GATEWAY_ADMIN_URL } from "./proxy-env.ts";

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
  /** The response of a successful request. Any other status throws. */
  readonly send: (request: AdminRequest) => Promise<Response>;
};

const TIMEOUT_MS = 30_000;
const MAX_ERROR_LENGTH = 300;

/** Refuses an untrusted origin before it asks for the token, and on every request. */
export async function openGatewayAdmin(options: {
  readonly adminUrl: string;
  readonly token: () => Promise<string>;
  readonly fetchImpl?: GatewayFetch | undefined;
}): Promise<GatewayAdmin> {
  assertTrustedGatewayOrigin(options.adminUrl);
  const token = await options.token();
  const fetchImpl = options.fetchImpl ?? fetch;
  const actor = `toolkit-llm-keys/${crypto.randomUUID()}`;
  return {
    actor,
    send: async ({ method, path, body }) => {
      assertTrustedGatewayOrigin(options.adminUrl);
      const response = await fetchImpl(
        `${DEFAULT_GATEWAY_ADMIN_URL}/admin/v1${path}`,
        {
          method,
          redirect: "error",
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: {
            authorization: `Bearer ${token}`,
            "x-llm-admin-actor": actor,
            ...(body === undefined
              ? {}
              : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
      );
      if (response.ok) return response;
      const text = await response.text();
      const detail = text.trim().slice(0, MAX_ERROR_LENGTH);
      throw new GatewayRejection(
        response.status,
        `llm-gateway answered ${String(response.status)} to ${method} ${path}: ${detail || response.statusText}`,
      );
    },
  };
}
