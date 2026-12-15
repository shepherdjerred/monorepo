import { z } from "zod";
import { openAiKeyScopes } from "#scripts/openai-key-limits.ts";
import { parsePrivateJson } from "./secret-read.ts";

const accountsSchema = z.object({
  openai_service_accounts: z.record(
    z.string(),
    z.object({
      name: z.string(),
      project_key: z.string(),
      key_scopes: openAiKeyScopes.optional(),
    }),
  ),
});

const handoffIdentitySchema = z.object({
  api_key_id: z.string().regex(/^key_[\w-]+$/u),
  project_id: z.string().regex(/^proj_[\w-]+$/u),
  project_key: z.string(),
  service_account_id: z.string().min(1),
});

const apiKeySchema = z.object({
  id: z.string(),
  owner: z.object({
    type: z.literal("service_account"),
    service_account: z.object({ id: z.string(), name: z.string() }),
  }),
  scopes: z.array(z.string()).optional(),
});

type ScopedKey = z.infer<typeof handoffIdentitySchema> & {
  unit: string;
  accountName: string;
  scopes: string[];
};
type FetchKey = (url: string, init: RequestInit) => Promise<Response>;

function selectScopedKeys(
  desired: unknown,
  raw: unknown,
  selectedUnits: readonly string[],
): ScopedKey[] {
  const { openai_service_accounts: accounts } = accountsSchema.parse(desired);
  const accountsByUnit = new Map(Object.entries(accounts));
  const records = z.record(z.string(), z.unknown()).safeParse(raw);
  return selectedUnits.flatMap((unit) => {
    const account = accountsByUnit.get(unit);
    if (account?.key_scopes === undefined) return [];
    const identity = handoffIdentitySchema.safeParse(records.data?.[unit]);
    if (!identity.success || identity.data.project_key !== account.project_key)
      throw new Error(`Missing or mismatched OpenAI key identity for ${unit}.`);
    return [
      {
        ...identity.data,
        unit,
        accountName: account.name,
        scopes: account.key_scopes,
      },
    ];
  });
}

async function requestKey(
  key: ScopedKey,
  adminKey: string,
  fetcher: FetchKey,
  method: "GET" | "POST",
) {
  const url = `https://api.openai.com/v1/organization/projects/${key.project_id}/api_keys/${key.api_key_id}`;
  let response: Response;
  try {
    response = await fetcher(url, {
      method,
      headers: {
        Authorization: `Bearer ${adminKey}`,
        "Content-Type": "application/json",
      },
      ...(method === "POST"
        ? { body: JSON.stringify({ scopes: key.scopes }) }
        : {}),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error(`OpenAI key ${method} failed for ${key.unit}.`);
  }
  if (!response.ok)
    throw new Error(
      `OpenAI key ${method} failed for ${key.unit} (HTTP ${String(response.status)}).`,
    );

  const observed = parsePrivateJson(await response.text(), apiKeySchema);
  if (
    observed.id !== key.api_key_id ||
    observed.owner.service_account.id !== key.service_account_id ||
    observed.owner.service_account.name !== key.accountName
  ) {
    throw new Error(`OpenAI key identity did not match for ${key.unit}.`);
  }
  return observed.scopes;
}

function scopesMatch(expected: string[], observed: string[]): boolean {
  return (
    expected.length === observed.length &&
    expected.every((scope) => observed.includes(scope))
  );
}

async function reconcileKeyScopes(
  key: ScopedKey,
  adminKey: string,
  fetcher: FetchKey,
  action: "apply" | "verify",
) {
  const { unit, scopes } = key;
  const observed = await requestKey(key, adminKey, fetcher, "GET");
  if (observed !== undefined && scopesMatch(scopes, observed))
    return { unit, scopes, status: "matches" };
  if (action === "verify")
    return {
      unit,
      scopes,
      status: observed === undefined ? "unreported" : "differs",
    };

  const applied = await requestKey(key, adminKey, fetcher, "POST");
  const updated = await requestKey(key, adminKey, fetcher, "GET");
  const reported = updated ?? applied;
  if (reported !== undefined && !scopesMatch(scopes, reported))
    throw new Error(`OpenAI did not apply the declared scopes for ${unit}.`);
  // The documented read response does not promise to expose the scopes.
  return {
    unit,
    scopes,
    status: updated === undefined ? "update-acknowledged" : "matches",
  };
}

export async function reconcileOpenAiKeyScopes(
  desired: unknown,
  raw: unknown,
  units: readonly string[],
  options: {
    action: "apply" | "dry-run" | "verify";
    adminKey?: string | undefined;
    fetcher?: FetchKey;
  },
) {
  const keys = selectScopedKeys(desired, raw, units);
  if (options.action === "dry-run")
    return keys.map(({ unit, scopes }) => ({
      unit,
      scopes,
      status: "planned",
    }));
  if (keys.length === 0) return [];

  const { adminKey, fetcher = fetch } = options;
  if (adminKey === undefined || adminKey === "")
    throw new Error("Scoped OpenAI handoff requires OPENAI_ADMIN_KEY.");

  const receipts = [];
  for (const key of keys)
    receipts.push(
      await reconcileKeyScopes(key, adminKey, fetcher, options.action),
    );
  return receipts;
}
