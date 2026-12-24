import { assertTrustedGatewayOrigin } from "#lib/llm/gateway-origin.ts";
import { DEFAULT_GATEWAY_ADMIN_URL } from "#lib/llm/proxy-env.ts";

export type QuotaFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

type QuotaRequest = {
  readonly adminUrl?: string | undefined;
  readonly token: string;
  readonly fetchImpl?: QuotaFetch | undefined;
};

/** The one place quotas sends the admin token. A redirect fails the request. */
function fetchQuotas(
  options: QuotaRequest,
  init: { readonly method: "GET" } | { readonly method: "POST"; body: string },
): Promise<Response> {
  assertTrustedGatewayOrigin(options.adminUrl ?? DEFAULT_GATEWAY_ADMIN_URL);
  return (options.fetchImpl ?? fetch)(
    `${DEFAULT_GATEWAY_ADMIN_URL}/admin/v1/quotas`,
    {
      ...init,
      redirect: "error",
      headers: {
        authorization: `Bearer ${options.token}`,
        ...(init.method === "POST"
          ? { "content-type": "application/json" }
          : {}),
      },
    },
  );
}

async function readError(response: Response): Promise<string> {
  const body = await response.text();
  return body.trim().length > 0 ? body : response.statusText;
}

/** POST a `grok usage --json` body to the gateway admin quota route. */
export async function pushGrokUsage(
  options: QuotaRequest & { readonly body: string },
): Promise<void> {
  const response = await fetchQuotas(options, {
    method: "POST",
    body: options.body,
  });
  if (!response.ok) {
    throw new Error(
      `llm-gateway rejected the grok usage snapshot (${String(response.status)}): ${await readError(response)}`,
    );
  }
}

/** GET `/admin/v1/quotas`. */
export async function listQuotas(options: QuotaRequest): Promise<unknown> {
  const response = await fetchQuotas(options, { method: "GET" });
  if (!response.ok) {
    throw new Error(
      `llm-gateway quota list failed (${String(response.status)}): ${await readError(response)}`,
    );
  }
  return response.json();
}
