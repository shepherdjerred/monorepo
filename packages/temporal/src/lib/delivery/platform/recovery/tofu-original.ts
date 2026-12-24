import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import { STACK_MANIFEST } from "homelab/scripts/tofu/tofu-stack-manifest.ts";

const Url = z.string().or(z.null().transform(() => ""));
const Application = z.object({
  id: z.string().min(1),
  description: z.string(),
  custom_install_url: Url,
  interactions_endpoint_url: Url,
  role_connections_verification_url: Url,
  tags: z
    .array(z.string())
    .nullable()
    .transform((value) => (value ?? []).toSorted()),
  bot_public: z.boolean(),
  bot_require_code_grant: z.boolean(),
});
const Resource = z.object({
  address: z.string(),
  mode: z.string(),
  type: z.string(),
  values: z.unknown(),
});
const Plan = z.object({
  resource_changes: z.array(
    z.object({
      address: z.string(),
      mode: z.literal("managed"),
      change: z.object({
        actions: z.array(z.string()),
        before: z.record(z.string(), z.json()),
      }),
    }),
  ),
  prior_state: z.object({
    values: z.object({
      root_module: z.object({ resources: z.array(Resource) }),
    }),
  }),
});
const discordSecrets = STACK_MANIFEST.discord.secretObject;
if (discordSecrets === undefined)
  throw new Error("Discord owning credential manifest is missing");
const aliases = Object.entries(discordSecrets.entries).map(
  ([name, credential]) => ({ alias: name.replaceAll("-", "_"), credential }),
);

/** Discord resource refresh omits tags; independently read each owning application too. */
async function readDiscordApplications(retained: ReadonlySet<string>) {
  const applications: Record<string, unknown> = {};
  for (const { alias, credential } of aliases) {
    if (!retained.has(alias)) continue;
    const token = Bun.env[credential];
    if (token === undefined || token.length === 0)
      throw new Error("Original Discord inspection credential is missing");
    const response = await fetch(
      "https://discord.com/api/v10/applications/@me",
      {
        headers: { Authorization: `Bot ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!response.ok)
      throw new Error(
        "Independent Discord application inspection failed; provider output withheld",
      );
    const raw: unknown = await response.json();
    const value = z.record(z.string(), z.unknown()).parse(raw);
    if (
      Object.hasOwn(value, "tags") &&
      !z.array(z.string()).safeParse(value["tags"]).success
    )
      throw new Error(
        "Independent Discord application tags are invalid; provider values withheld",
      );
    applications[alias] = {
      ...value,
      custom_install_url: value["custom_install_url"] ?? null,
      interactions_endpoint_url: value["interactions_endpoint_url"] ?? null,
      role_connections_verification_url:
        value["role_connections_verification_url"] ?? null,
      tags: value["tags"] ?? null,
    };
  }
  return applications;
}

const settingsAddress = (alias: string) =>
  `discord_application_settings.${alias}`;
const dataAddress = (alias: string) =>
  `data.discord_current_application.${alias}`;

/**
 * Aliases whose original plan only forgets the resource. Forgetting edits
 * OpenTofu state and calls no provider, so such a resource may already be
 * gone from state and has no computed application baseline.
 */
function forgottenAliases(original: z.infer<typeof Plan>) {
  const forgotten = new Set(
    original.resource_changes
      .filter(({ change }) => canonicalJson(change.actions) === '["forget"]')
      .map((row) => row.address),
  );
  return aliases
    .map(({ alias }) => alias)
    .filter((alias) => forgotten.has(settingsAddress(alias)));
}

function managedBefore(
  plan: z.infer<typeof Plan>,
  required: readonly string[],
  optional: readonly string[] = [],
) {
  const found = plan.resource_changes.map((row) => row.address);
  const expected = [
    ...required,
    ...optional.filter((address) => found.includes(address)),
  ];
  if (canonicalJson(found.toSorted()) !== canonicalJson(expected.toSorted()))
    throw new Error(
      "Original target requires the complete unique managed Discord inventory",
    );
  return new Map(
    plan.resource_changes.map((row) => [row.address, row.change.before]),
  );
}

function applicationBaseline(
  original: z.infer<typeof Plan>,
  retained: readonly string[],
) {
  const data = original.prior_state.values.root_module.resources.filter(
    (row) => row.mode === "data",
  );
  if (
    canonicalJson(data.map((row) => row.address).toSorted()) !==
      canonicalJson(retained.map((alias) => dataAddress(alias)).toSorted()) ||
    data.some((row) => row.type !== "discord_current_application")
  )
    throw new Error(
      "Original target requires every unique computed application baseline",
    );
  return data
    .map((row) => {
      const value = Application.safeParse(row.values);
      if (!value.success)
        throw new Error(
          "Original computed application baseline is missing or unknown; provider values withheld",
        );
      return {
        alias: row.address.slice(dataAddress("").length),
        value: value.data,
      };
    })
    .sort((a, b) => a.alias.localeCompare(b.alias));
}

/** Prove the ORIGINAL TARGET, not unchanged state history or successful acceptance. */
export function requireOriginalDiscordTarget(
  original: unknown,
  current: unknown,
  applications: unknown,
) {
  const parsed = z
    .object({
      original: Plan,
      current: Plan,
      applications: z.record(z.string(), Application),
    })
    .safeParse({ original, current, applications });
  if (!parsed.success)
    throw new Error(
      "Original or fresh Discord baseline is incomplete or unknown; provider values withheld",
    );
  const forgotten = forgottenAliases(parsed.data.original);
  const retained = aliases
    .map(({ alias }) => alias)
    .filter((alias) => !forgotten.includes(alias));
  const before = managedBefore(
    parsed.data.original,
    aliases.map(({ alias }) => settingsAddress(alias)),
  );
  const fresh = managedBefore(
    parsed.data.current,
    retained.map((alias) => settingsAddress(alias)),
    forgotten.map((alias) => settingsAddress(alias)),
  );
  const baseline = applicationBaseline(parsed.data.original, retained);
  if (
    canonicalJson(Object.keys(parsed.data.applications).toSorted()) !==
    canonicalJson(retained.toSorted())
  )
    throw new Error(
      "Original target requires every unique independent application read",
    );
  if (
    [...fresh].some(
      ([address, value]) =>
        canonicalJson(value) !== canonicalJson(before.get(address)),
    ) ||
    baseline.some(
      (row) =>
        canonicalJson(row.value) !==
        canonicalJson(parsed.data.applications[row.alias]),
    )
  )
    throw new Error(
      "Provider target differs from its authenticated original pre-apply baseline",
    );
  const managed = [...before]
    .map(([address, value]) => ({ address, value }))
    .sort((a, b) => a.address.localeCompare(b.address));
  return {
    baseline: createHash("sha256")
      .update(canonicalJson({ managed, applications: baseline }))
      .digest("hex"),
    forgotten,
  };
}

/** Reads each retained application itself, then proves the original target. */
export async function proveOriginalDiscordTarget(
  original: unknown,
  current: unknown,
) {
  const plan = Plan.safeParse(original);
  if (!plan.success)
    throw new Error(
      "Original or fresh Discord baseline is incomplete or unknown; provider values withheld",
    );
  const forgotten = new Set(forgottenAliases(plan.data));
  return requireOriginalDiscordTarget(
    original,
    current,
    await readDiscordApplications(
      new Set(
        aliases
          .map(({ alias }) => alias)
          .filter((alias) => !forgotten.has(alias)),
      ),
    ),
  );
}
