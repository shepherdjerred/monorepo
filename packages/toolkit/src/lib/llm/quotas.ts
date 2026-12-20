import { DEFAULT_GATEWAY_ADMIN_URL } from "#lib/llm/proxy-env.ts";

export type QuotaFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

function adminQuotasUrl(adminUrl: string): string {
  return `${adminUrl.replace(/\/+$/u, "")}/admin/v1/quotas`;
}

async function readError(response: Response): Promise<string> {
  const body = await response.text();
  return body.trim().length > 0 ? body : response.statusText;
}

/** POST a `grok usage --json` body to the gateway admin quota route. */
export async function pushGrokUsage(options: {
  readonly adminUrl?: string | undefined;
  readonly token: string;
  readonly body: string;
  readonly fetchImpl?: QuotaFetch | undefined;
}): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(
    adminQuotasUrl(options.adminUrl ?? DEFAULT_GATEWAY_ADMIN_URL),
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.token}`,
        "content-type": "application/json",
      },
      body: options.body,
    },
  );
  if (!response.ok) {
    throw new Error(
      `llm-gateway rejected the grok usage snapshot (${String(response.status)}): ${await readError(response)}`,
    );
  }
}

/** GET `/admin/v1/quotas`. */
export async function listQuotas(options: {
  readonly adminUrl?: string | undefined;
  readonly token: string;
  readonly fetchImpl?: QuotaFetch | undefined;
}): Promise<unknown> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(
    adminQuotasUrl(options.adminUrl ?? DEFAULT_GATEWAY_ADMIN_URL),
    {
      headers: { authorization: `Bearer ${options.token}` },
    },
  );
  if (!response.ok) {
    throw new Error(
      `llm-gateway quota list failed (${String(response.status)}): ${await readError(response)}`,
    );
  }
  return response.json();
}
