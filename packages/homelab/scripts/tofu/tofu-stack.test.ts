import { describe, expect, test } from "vitest";
import { chmod, mkdir, mkdtemp, rm, rmdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  buildTofuEnvironment,
  desiredStateVariableValue,
  interpretPlanExit,
  parseTofuStackFlags,
  selectStackCredentials,
  stackInitArguments,
  validationEnvironment,
  validationInitArguments,
} from "./tofu-stack.ts";
import {
  buildServiceAccountEnvFile,
  runServiceAccountPlan,
  serviceAccountPlanCommand,
} from "./tofu-service-account.ts";
import { TransientError } from "@shepherdjerred/root-scripts/lib/transient-error.ts";
import { VAULT_ID } from "#cdk8s/scripts/onepassword-lib.ts";
import {
  assertStackExecutionContext,
  dockerTokenPlanSummary,
} from "./dockerhub-tokens.ts";
import { STACK_MANIFEST, parseTofuStack } from "./tofu-stack-manifest.ts";
import {
  asuswrtProviderInstallationConfig,
  asuswrtProviderPin,
} from "./asuswrt-provider.ts";
import {
  loadProviderPins,
  lockedProviders,
  providerAddress,
  requirePin,
} from "./provider-versions.ts";
import type { TofuStack } from "@shepherdjerred/ops-model/platform-policy.ts";
import {
  collectOnePasswordTargets,
  loadPlatformDesiredState,
  platformDesiredStateVariables,
  type PlatformStack,
} from "#scripts/platform-desired-state.ts";

const STATE_SOURCES = [
  "SEAWEEDFS_TOFU_STATE_ACCESS_KEY_ID",
  "SEAWEEDFS_TOFU_STATE_SECRET_ACCESS_KEY",
];

async function temporaryDirectory(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), "tofu-stack-"));
}

const STACKS: readonly TofuStack[] = [
  "application-secrets",
  "anthropic",
  "anthropic-federation",
  "argocd",
  "arr",
  "asuswrt",
  "backblaze",
  "cloudflare",
  "cloudflare-tokens",
  "discord",
  "dockerhub",
  "dockerhub-tokens",
  "github",
  "google",
  "openai",
  "seaweedfs",
  "tailscale",
];

test("dry-run locates the synthesized OpenAI stack on the host filesystem", async () => {
  const child = Bun.spawn(
    [
      process.execPath,
      fileURLToPath(new URL("tofu-stack.ts", import.meta.url)),
      "openai",
      "validate",
      "--dry-run",
    ],
    { stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect({ exitCode, stdout: stdout.trim(), stderr: stderr.trim() }).toEqual({
    exitCode: 0,
    stdout: "DRYRUN: would run tofu validate for openai",
    stderr: "",
  });
});

describe("OpenTofu credential contracts", () => {
  test("token plans expose resource actions without credentials or authentication diagnostics", () => {
    const summary = dockerTokenPlanSummary(
      [
        JSON.stringify({
          type: "planned_change",
          change: {
            resource: { addr: "docker_access_token.automation[reader]" },
            action: "create",
            token: "private-fixture-value",
          },
        }),
        JSON.stringify({
          type: "diagnostic",
          diagnostic: { detail: "private-mfa-fixture" },
        }),
        JSON.stringify({
          type: "outputs",
          outputs: { credentials: { value: "private-output-fixture" } },
        }),
      ].join("\n"),
    );
    expect(summary).toEqual(["create: docker_access_token.automation[reader]"]);
    expect(() => dockerTokenPlanSummary("private-non-json-fixture")).toThrow(
      "details withheld",
    );
  });
  test("keeps Docker account authentication out of the token stack environment", () => {
    const requested: string[] = [];
    const environment = buildTofuEnvironment("dockerhub-tokens", (name) => {
      requested.push(name);
      return `${name}-value`;
    });
    expect(requested.toSorted()).toEqual(
      [...STATE_SOURCES, "TOFU_STATE_ENCRYPTION_PASSPHRASE"].toSorted(),
    );
    expect(environment["DOCKER_USERNAME"]).toBeUndefined();
    expect(environment["DOCKER_PASSWORD"]).toBeUndefined();
  });

  test("forwards only an explicitly supplied operator account credential pair", () => {
    const previousUsername = Bun.env["DOCKER_USERNAME"];
    const previousPassword = Bun.env["DOCKER_PASSWORD"];
    try {
      Bun.env["DOCKER_USERNAME"] = "operator-fixture";
      delete Bun.env["DOCKER_PASSWORD"];
      expect(() =>
        buildTofuEnvironment("dockerhub-tokens", () => "fixture"),
      ).toThrow("both DOCKER_USERNAME and DOCKER_PASSWORD");
      Bun.env["DOCKER_PASSWORD"] = "operator-fixture-value";
      const environment = buildTofuEnvironment(
        "dockerhub-tokens",
        () => "fixture",
      );
      expect(environment["DOCKER_USERNAME"]).toBe("operator-fixture");
      expect(environment["DOCKER_PASSWORD"]).toBe("operator-fixture-value");
      const repositoryEnvironment = buildTofuEnvironment(
        "dockerhub",
        () => "repository-fixture",
      );
      expect(repositoryEnvironment["DOCKER_PASSWORD"]).toBe(
        "repository-fixture",
      );
    } finally {
      if (previousUsername === undefined) delete Bun.env["DOCKER_USERNAME"];
      else Bun.env["DOCKER_USERNAME"] = previousUsername;
      if (previousPassword === undefined) delete Bun.env["DOCKER_PASSWORD"];
      else Bun.env["DOCKER_PASSWORD"] = previousPassword;
    }
  });

  test.each(["true", "1", "woodpecker"])(
    "CI=%s can validate token declarations but cannot operate the account",
    (ci) => {
      expect(() =>
        assertStackExecutionContext("dockerhub-tokens", "validate", ci),
      ).not.toThrow();
      for (const action of ["plan", "apply"] as const) {
        expect(() =>
          assertStackExecutionContext("dockerhub-tokens", action, ci),
        ).toThrow("operator-only");
      }
    },
  );

  test("allows an operator to manage tokens without changing other stacks", () => {
    expect(() =>
      assertStackExecutionContext("dockerhub-tokens", "apply", undefined),
    ).not.toThrow();
    expect(() =>
      assertStackExecutionContext("dockerhub", "apply", "true"),
    ).not.toThrow();
  });

  test("Delivery reuses the operator while tailnet policy keeps only its existing ACL OAuth credentials", () => {
    expect(() => parseTofuStack("tailscale-delivery")).toThrow(
      "Unknown OpenTofu stack",
    );
    const requested: string[] = [];
    const environment = buildTofuEnvironment("tailscale", (name) => {
      requested.push(name);
      return `${name}-fixture`;
    });
    expect(requested.toSorted()).toEqual(
      [
        ...STATE_SOURCES,
        "TAILSCALE_OAUTH_CLIENT_ID",
        "TAILSCALE_OAUTH_CLIENT_SECRET",
      ].toSorted(),
    );
    expect(environment["TAILSCALE_API_KEY"]).toBeUndefined();
    expect(environment["OP_SERVICE_ACCOUNT_TOKEN"]).toBeUndefined();
    expect(
      environment["TF_VAR_tofu_state_encryption_passphrase"],
    ).toBeUndefined();
  });

  test.each(STACKS)("%s requests only its declared credentials", (stack) => {
    const requested: string[] = [];
    buildTofuEnvironment(stack, (environmentName) => {
      requested.push(environmentName);
      return `${environmentName}-value`;
    });
    const definition = STACK_MANIFEST[stack];
    const objectSources =
      definition.secretObject === undefined
        ? []
        : Object.values(definition.secretObject.entries);

    expect(requested.toSorted()).toEqual(
      [
        ...STATE_SOURCES,
        ...definition.credentials.map(({ source }) => source),
        ...objectSources,
      ].toSorted(),
    );
  });

  test("does not inherit an unrelated ambient credential", () => {
    Bun.env["UNRELATED_PLATFORM_SECRET"] = "must-not-cross-boundary";
    try {
      const environment = buildTofuEnvironment(
        "openai",
        (name) => `${name}-value`,
      );
      expect(environment["UNRELATED_PLATFORM_SECRET"]).toBeUndefined();
    } finally {
      delete Bun.env["UNRELATED_PLATFORM_SECRET"];
    }
  });

  test("requires the Cloudflare token registry for direct OpenTofu runs", async () => {
    const configuration: unknown = await Bun.file(
      new URL("../../src/tofu/cloudflare-tokens/main.tf.json", import.meta.url),
    ).json();
    const { variable } = z
      .looseObject({
        variable: z.looseObject({
          cloudflare_api_tokens: z.record(z.string(), z.unknown()),
        }),
      })
      .parse(configuration);
    expect(variable.cloudflare_api_tokens).not.toHaveProperty("default");
  });

  test("keeps validation and stack init lockfiles read-only without requiring an AsusWRT lockfile", () => {
    for (const stack of ["openai", "apple", "apple-portal"] as const) {
      expect(validationInitArguments(stack)).toContain("-lockfile=readonly");
      expect(validationInitArguments(stack)).not.toContain("-upgrade");
      expect(stackInitArguments(stack)).toContain("-lockfile=readonly");
    }
    expect(validationInitArguments("asuswrt")).not.toContain(
      "-lockfile=readonly",
    );
    expect(stackInitArguments("asuswrt")).not.toContain("-lockfile=readonly");
  });
});

describe("OpenTofu validation plugin cache", () => {
  test("validationEnvironment always drops ambient TF_PLUGIN_CACHE_DIR and only promotes TOFU_VALIDATION_PLUGIN_CACHE_DIR for registry-backed stacks", async () => {
    const previousPluginCache = Bun.env["TF_PLUGIN_CACHE_DIR"];
    const previousValidationCache = Bun.env["TOFU_VALIDATION_PLUGIN_CACHE_DIR"];
    const createdDataRoots: string[] = [];

    try {
      Bun.env["TF_PLUGIN_CACHE_DIR"] = "/persistent/cross-pr-cache";
      delete Bun.env["TOFU_VALIDATION_PLUGIN_CACHE_DIR"];
      const withoutValidationCache = await validationEnvironment(
        STACK_MANIFEST.github,
      );
      createdDataRoots.push(withoutValidationCache.dataRoot);
      expect(withoutValidationCache.env["TF_PLUGIN_CACHE_DIR"]).toBeUndefined();
      expect(
        withoutValidationCache.env["TOFU_VALIDATION_PLUGIN_CACHE_DIR"],
      ).toBeUndefined();

      Bun.env["TOFU_VALIDATION_PLUGIN_CACHE_DIR"] = "/tmp/per-run-plugin-cache";
      const registryStack = await validationEnvironment(STACK_MANIFEST.github);
      createdDataRoots.push(registryStack.dataRoot);
      expect(registryStack.env["TF_PLUGIN_CACHE_DIR"]).toBe(
        "/tmp/per-run-plugin-cache",
      );
      expect(
        registryStack.env["TOFU_VALIDATION_PLUGIN_CACHE_DIR"],
      ).toBeUndefined();

      const localProviderStack = await validationEnvironment(
        STACK_MANIFEST.asuswrt,
      );
      createdDataRoots.push(localProviderStack.dataRoot);
      expect(localProviderStack.env["TF_PLUGIN_CACHE_DIR"]).toBeUndefined();
      expect(
        localProviderStack.env["TOFU_VALIDATION_PLUGIN_CACHE_DIR"],
      ).toBeUndefined();

      const operationalEnv = buildTofuEnvironment(
        "github",
        (name) => `${name}-value`,
      );
      expect(operationalEnv["TF_PLUGIN_CACHE_DIR"]).toBe(
        "/persistent/cross-pr-cache",
      );
      expect(
        operationalEnv["TOFU_VALIDATION_PLUGIN_CACHE_DIR"],
      ).toBeUndefined();

      Bun.env["TOFU_VALIDATION_PLUGIN_CACHE_DIR"] = "";
      const emptyValidationCache = await validationEnvironment(
        STACK_MANIFEST.github,
      );
      createdDataRoots.push(emptyValidationCache.dataRoot);
      expect(emptyValidationCache.env["TF_PLUGIN_CACHE_DIR"]).toBeUndefined();
      expect(
        emptyValidationCache.env["TOFU_VALIDATION_PLUGIN_CACHE_DIR"],
      ).toBeUndefined();
    } finally {
      if (previousPluginCache === undefined)
        delete Bun.env["TF_PLUGIN_CACHE_DIR"];
      else Bun.env["TF_PLUGIN_CACHE_DIR"] = previousPluginCache;
      if (previousValidationCache === undefined)
        delete Bun.env["TOFU_VALIDATION_PLUGIN_CACHE_DIR"];
      else
        Bun.env["TOFU_VALIDATION_PLUGIN_CACHE_DIR"] = previousValidationCache;
      for (const dataRoot of createdDataRoots) {
        await rm(dataRoot, { recursive: true, force: true });
      }
    }
  });
});

const PLATFORM_STACKS: readonly PlatformStack[] = [
  "openai",
  "anthropic",
  "anthropic-federation",
  "google",
  "discord",
  "cloudflare-tokens",
];

test("static cache uses only six-zone purge authority and its existing handoff", async () => {
  const stackDir = fileURLToPath(
    new URL("../../src/tofu/cloudflare-tokens/", import.meta.url),
  );
  const desired = await loadPlatformDesiredState(stackDir, "cloudflare-tokens");
  const token = z
    .object({
      cloudflare_api_tokens: z.object({
        "delivery-static-cache": z.record(z.string(), z.unknown()),
      }),
    })
    .parse(desired).cloudflare_api_tokens["delivery-static-cache"];
  expect(token).toEqual({
    name: "Delivery static cache purge",
    policies: [
      {
        effect: "allow",
        permission_groups: [
          { id: "e17beae8b8cb423a99b1730f21238bed", name: "Cache Purge" },
        ],
        resources: {
          "com.cloudflare.api.account.zone.3584931497b83f9359a3cc2983cc5cb4":
            "*",
          "com.cloudflare.api.account.zone.ec9aaac18b0aae64b456e54773d11e66":
            "*",
          "com.cloudflare.api.account.zone.bc4593740e6621ab2e64799c63441bfd":
            "*",
          "com.cloudflare.api.account.zone.879487f81194d63121d0b8dddd16f08f":
            "*",
          "com.cloudflare.api.account.zone.d4036b55fca60ca5f998866309e951d8":
            "*",
          "com.cloudflare.api.account.zone.efb999158b3977e07b26f6a74809c80a":
            "*",
        },
      },
    ],
    expires_on: "2027-10-17T23:59:59Z",
    status: "active",
    vault_item_id: "la7gkfl5eqtxiiv2hq3qujx2gi",
    vault_field: "credential",
  });
});

describe("committed platform desired state", () => {
  test("rejects a nonboolean Cloudflare token management flag", async () => {
    const stackDir = await temporaryDirectory();
    await Bun.write(
      `${stackDir}/desired-state.json`,
      JSON.stringify({
        $schema: "../platform-desired-state.schema.json",
        platform: "cloudflare-tokens",
        cloudflare_api_tokens: {
          broken: {
            managed: "false",
            supersedes_id: "legacy-token",
            name: "Replacement",
            policies: [
              {
                effect: "allow",
                permission_groups: [{ id: "permission", name: "DNS Read" }],
                resources: { zone: "*" },
              },
            ],
            vault_item_id: "item",
            vault_field: "CLOUDFLARE_API_TOKEN",
          },
        },
      }),
    );
    await expect(
      loadPlatformDesiredState(stackDir, "cloudflare-tokens"),
    ).rejects.toThrow("expected boolean");
  });

  test.each(PLATFORM_STACKS)("%s matches its schema", async (platform) => {
    const stackDir = fileURLToPath(
      new URL(`../../src/tofu/${platform}/`, import.meta.url),
    );
    await expect(
      loadPlatformDesiredState(stackDir, platform),
    ).resolves.toBeDefined();
  });

  test("rejects undeclared top-level variables", async () => {
    const stackDir = await temporaryDirectory();
    await Bun.write(
      `${stackDir}/desired-state.json`,
      JSON.stringify({
        $schema: "../../platform-desired-state.schema.json",
        platform: "cloudflare-tokens",
        cloudflare_api_tokens: {},
        unexpected: {},
      }),
    );
    await expect(
      loadPlatformDesiredState(stackDir, "cloudflare-tokens"),
    ).rejects.toThrow("Unrecognized key");
  });

  test("rejects a desired-state file for the wrong platform", async () => {
    const stackDir = await temporaryDirectory();
    await Bun.write(
      `${stackDir}/desired-state.json`,
      JSON.stringify({
        $schema: "../../platform-desired-state.schema.json",
        platform: "cloudflare-tokens",
        cloudflare_api_tokens: {},
      }),
    );
    await expect(loadPlatformDesiredState(stackDir, "openai")).rejects.toThrow(
      "Desired state for openai declares platform cloudflare-tokens",
    );
  });

  test("rejects malformed Discord application metadata", async () => {
    const stackDir = await temporaryDirectory();
    await Bun.write(
      `${stackDir}/desired-state.json`,
      JSON.stringify({
        $schema: "../../platform-desired-state.schema.json",
        platform: "discord",
        discord_bots: {
          broken: {
            application_name: "Broken",
            expected_application_id: "not-a-snowflake",
            vault_item_id: "item",
          },
        },
      }),
    );
    await expect(loadPlatformDesiredState(stackDir, "discord")).rejects.toThrow(
      "expected_application_id must be numeric",
    );
  });

  test("requires a valid 1Password item title for each minted Gemini key", async () => {
    const stackDir = await temporaryDirectory();
    await Bun.write(
      `${stackDir}/desired-state.json`,
      JSON.stringify({
        $schema: "../../platform-desired-state.schema.json",
        platform: "google",
        google_billing_account_id: null,
        google_quota_project_id: null,
        google_workloads: {
          birmel: {
            project_id: "sjerred-llm-birmel",
            display_name: "LLM birmel",
            monthly_budget_usd: 10,
            ai_studio_spend_cap_usd: 10,
            gemini_key_revision: 1,
            gemini_quota_limits: {
              "gemini-3-pro-image": {
                requests_per_day: 50,
                requests_per_minute: 5,
              },
            },
            // CDK8s references the item by this title, so it must be a
            // title the cluster's item path can carry.
            onepassword_item_title: "Birmel Gemini Key",
          },
        },
      }),
    );
    await expect(loadPlatformDesiredState(stackDir, "google")).rejects.toThrow(
      "onepassword_item_title",
    );
  });

  test("refuses a Gemini spend cap above its budget", async () => {
    // The budget is the early warning and the AI Studio cap is the stop. A cap
    // above the budget means the warning arrives after the stop should have.
    const stackDir = await temporaryDirectory();
    await Bun.write(
      `${stackDir}/desired-state.json`,
      JSON.stringify({
        $schema: "../../platform-desired-state.schema.json",
        platform: "google",
        google_billing_account_id: null,
        google_quota_project_id: null,
        google_workloads: {
          birmel: {
            project_id: "sjerred-llm-birmel",
            display_name: "LLM birmel",
            monthly_budget_usd: 10,
            ai_studio_spend_cap_usd: 50,
            gemini_key_revision: 1,
            gemini_quota_limits: {
              "gemini-3-pro-image": {
                requests_per_day: 50,
                requests_per_minute: 5,
              },
            },
            onepassword_item_title: "llm-gemini-birmel",
          },
        },
      }),
    );
    await expect(loadPlatformDesiredState(stackDir, "google")).rejects.toThrow(
      "must not exceed monthly_budget_usd",
    );
  });

  test.each([
    ["long token lifetimes", { token_lifetime_seconds: 3600 }, "1200"],
    ["wildcard service accounts", { kubernetes_service_account: "*" }, "regex"],
    [
      "the default account",
      { kubernetes_service_account: "default" },
      "dedicated service account",
    ],
  ] as const)("Anthropic federation rejects %s", async (_, override, error) => {
    const stackDir = await mkdtemp(
      path.join(tmpdir(), "anthropic-federation-"),
    );
    const desiredStatePath = path.join(stackDir, "desired-state.json");
    try {
      await Bun.write(
        desiredStatePath,
        JSON.stringify({
          $schema: "../../platform-desired-state.schema.json",
          platform: "anthropic-federation",
          anthropic_federation_manage_workspace_spend_limits: false,
          anthropic_federation_workspaces: {
            prod: { name: "prod", monthly_spend_limit_cents: "1000" },
          },
          anthropic_federation_issuer: {
            name: "cluster",
            issuer_url: "https://cluster.example",
            jwks_keys_json: "[]",
            max_jwt_lifetime_seconds: 3600,
          },
          anthropic_federation_workloads: {
            birmel: {
              workspace_key: "prod",
              namespace: "birmel",
              kubernetes_service_account: "birmel-llm",
              token_lifetime_seconds: 1200,
              onepassword_item_title: "birmel-anthropic-wif",
              ...override,
            },
          },
        }),
      );
      await expect(
        loadPlatformDesiredState(stackDir, "anthropic-federation"),
      ).rejects.toThrow(error);
    } finally {
      await rm(desiredStatePath, { force: true });
      await rmdir(stackDir);
    }
  });
});

describe("google_web_insights desired state", () => {
  test("validates google_web_insights when set or null", async () => {
    const stackDir = await temporaryDirectory();
    await Bun.write(
      `${stackDir}/desired-state.json`,
      JSON.stringify({
        $schema: "../platform-desired-state.schema.json",
        platform: "google",
        google_billing_account_id: null,
        google_quota_project_id: null,
        google_workloads: {},
        google_web_insights: null,
      }),
    );
    await expect(
      loadPlatformDesiredState(stackDir, "google"),
    ).resolves.toMatchObject({ google_web_insights: null });

    await Bun.write(
      `${stackDir}/desired-state.json`,
      JSON.stringify({
        $schema: "../platform-desired-state.schema.json",
        platform: "google",
        google_billing_account_id: null,
        google_quota_project_id: null,
        google_workloads: {},
        google_web_insights: {
          project_id: "short",
          display_name: "Web Insights",
          service_account_key_revision: 1,
          api_key_revision: 1,
          onepassword_item_title: "toolkit-google-web-insights",
        },
      }),
    );
    await expect(loadPlatformDesiredState(stackDir, "google")).rejects.toThrow(
      "project_id",
    );
  });
});

describe("platform credential handoffs", () => {
  test("collects handoffs nested in resource objects", () => {
    expect(
      collectOnePasswordTargets({
        direct: {
          vault_item_id: "direct-item",
          vault_field: "direct-field",
          name: "resource metadata",
        },
        nested: [
          {
            vault_item_id: "nested-item",
            vault_field: "nested-field",
          },
        ],
      }),
    ).toEqual([
      {
        vault_item_id: "direct-item",
        vault_field: "direct-field",
      },
      {
        vault_item_id: "nested-item",
        vault_field: "nested-field",
      },
    ]);
  });

  test("archived Anthropic keys retain metadata without a vault handoff", async () => {
    const stackDir = await temporaryDirectory();
    await Bun.write(
      `${stackDir}/desired-state.json`,
      JSON.stringify({
        $schema: "../platform-desired-state.schema.json",
        platform: "anthropic",
        anthropic_workspaces: {},
        anthropic_api_keys: {
          retired: {
            api_key_id: "apikey-retired",
            name: "Retired integration",
            status: "archived",
          },
        },
        anthropic_workspace_members: {},
      }),
    );
    const state = await loadPlatformDesiredState(stackDir, "anthropic");
    expect(collectOnePasswordTargets(state)).toEqual([]);
  });

  test.each(["active", "inactive"])(
    "%s Anthropic keys still require a vault handoff",
    async (status) => {
      const stackDir = await temporaryDirectory();
      await Bun.write(
        `${stackDir}/desired-state.json`,
        JSON.stringify({
          $schema: "../platform-desired-state.schema.json",
          platform: "anthropic",
          anthropic_workspaces: {},
          anthropic_api_keys: {
            missing: { api_key_id: "apikey-missing", name: "Missing", status },
          },
          anthropic_workspace_members: {},
        }),
      );
      await expect(
        loadPlatformDesiredState(stackDir, "anthropic"),
      ).rejects.toThrow();
    },
  );

  test("archived Anthropic keys cannot retain a vault handoff", async () => {
    const stackDir = await temporaryDirectory();
    await Bun.write(
      `${stackDir}/desired-state.json`,
      JSON.stringify({
        $schema: "../platform-desired-state.schema.json",
        platform: "anthropic",
        anthropic_workspaces: {},
        anthropic_api_keys: {
          retired: {
            api_key_id: "apikey-retired",
            name: "Retired integration",
            status: "archived",
            vault_item_id: "obsolete-item",
            vault_field: "obsolete-key",
          },
        },
        anthropic_workspace_members: {},
      }),
    );
    await expect(
      loadPlatformDesiredState(stackDir, "anthropic"),
    ).rejects.toThrow();
  });

  test.each([
    {},
    { anthropic_manage_spend_limits: false },
    { anthropic_manage_spend_limits: true },
  ])(
    "preserves Anthropic cap amounts with API management setting %j",
    (apiManagement) => {
      const state = platformDesiredStateVariables(
        {
          $schema: "../platform-desired-state.schema.json",
          platform: "anthropic",
          ...apiManagement,
          anthropic_workspaces: { hermes: { name: "hermes" } },
          anthropic_api_keys: {},
          anthropic_workspace_members: {},
          anthropic_organization_spend_limits: {
            monthly: { amount: "10000", period: "monthly" },
          },
          anthropic_workspace_spend_limits: {
            "hermes-monthly": {
              workspace_key: "hermes",
              amount: "2500",
              period: "monthly",
            },
          },
        },
        "anthropic",
      );
      expect(state["anthropic_manage_spend_limits"]).toBe(
        apiManagement.anthropic_manage_spend_limits,
      );
      expect(state["anthropic_organization_spend_limits"]).toEqual({
        monthly: { amount: "10000", period: "monthly" },
      });
      expect(state["anthropic_workspace_spend_limits"]).toEqual({
        "hermes-monthly": {
          workspace_key: "hermes",
          amount: "2500",
          period: "monthly",
        },
      });
    },
  );

  test.each(["ghost", "constructor"])(
    "rejects Anthropic workspace spend limit referencing unknown workspace key %s",
    async (workspaceKey) => {
      const stackDir = await temporaryDirectory();
      await Bun.write(
        `${stackDir}/desired-state.json`,
        JSON.stringify({
          $schema: "../platform-desired-state.schema.json",
          platform: "anthropic",
          anthropic_workspaces: {},
          anthropic_api_keys: {},
          anthropic_workspace_members: {},
          anthropic_workspace_spend_limits: {
            "bad-monthly": {
              workspace_key: workspaceKey,
              amount: "2500",
              period: "monthly",
            },
          },
        }),
      );
      await expect(
        loadPlatformDesiredState(stackDir, "anthropic"),
      ).rejects.toThrow(/Unknown Anthropic workspace key/u);
    },
  );

  test("collects Discord item-only handoffs", () => {
    expect(
      collectOnePasswordTargets({
        discord_bots: {
          birmel: {
            application_name: "Birmel",
            expected_application_id: "123",
            vault_item_id: "birmel-item",
          },
        },
      }),
    ).toEqual([{ vault_item_id: "birmel-item" }]);
  });
});

describe("desired-state variables", () => {
  test("passes strings literally and encodes every other type", () => {
    // A string variable reads its environment value verbatim, so encoding it
    // would deliver the quotes too and fail the variable's own validation.
    expect(desiredStateVariableValue("012345-6789AB-CDEF01")).toBe(
      "012345-6789AB-CDEF01",
    );
    expect(desiredStateVariableValue(null)).toBe("null");
    expect(desiredStateVariableValue({ birmel: { budget: 10 } })).toBe(
      '{"birmel":{"budget":10}}',
    );
  });
});

const Observation = z.object({
  action: z.string(),
  data: z.string(),
  mode: z.number(),
  cache: z.string(),
  backendPresent: z.boolean(),
});

async function writeMockTofuExecutable(
  fixture: string,
  moduleBody: string,
): Promise<void> {
  if (process.platform === "win32") {
    const scriptPath = path.join(fixture, "tofu.mjs");
    await Bun.write(scriptPath, moduleBody);
    await Bun.write(
      path.join(fixture, "tofu.cmd"),
      `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`,
    );
    return;
  }
  const executable = path.join(fixture, "tofu");
  await Bun.write(executable, `#!${process.execPath}\n${moduleBody}`);
  await chmod(executable, 0o700);
}

test.each([
  { initExit: 0, planExit: 0, success: true },
  { initExit: 0, planExit: 2, success: true },
  { initExit: 1, planExit: 0, success: false },
  { initExit: 0, planExit: 1, success: false },
])(
  "plan data is private and removed for $initExit/$planExit",
  async ({ initExit, planExit, success }) => {
    const fixture = await mkdtemp(path.join(tmpdir(), "tofu-plan-test-"));
    const log = path.join(fixture, "observations.jsonl");
    try {
      await writeMockTofuExecutable(
        fixture,
        String.raw`import { appendFileSync, existsSync, statSync, writeFileSync } from "node:fs";
const action = process.argv[3];
const data = process.env.TF_DATA_DIR;
if (!data) throw new Error("No private data directory");
const backend = data + "/backend-fixture";
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ action, data,
  mode: statSync(data).mode & 0o777, cache: process.env.TF_PLUGIN_CACHE_DIR,
  backendPresent: existsSync(backend) }) + "\n");
if (action === "init") writeFileSync(backend, "synthetic backend fixture");
process.exit(action === "init" ? ${String(initExit)} : ${String(planExit)});
`,
      );
      const { output, exitCode } = await spawnFixtureGithubPlan(fixture, [], {
        TF_PLUGIN_CACHE_DIR: path.join(fixture, "provider-cache"),
        TF_DATA_DIR: path.join(fixture, "must-not-inherit"),
      });
      expect(exitCode === 0, output).toBe(success);
      const recorded = await Bun.file(log).text();
      const observations = recorded
        .trim()
        .split("\n")
        .map((line) => Observation.parse(JSON.parse(line)));
      expect(observations.map((item) => item.action)).toEqual(
        initExit === 0 ? ["init", "plan"] : ["init"],
      );
      const first = observations[0];
      if (first === undefined) throw new Error("Missing init observation");
      expect(first.data).toContain(path.join(fixture, "tofu-plan-"));
      if (process.platform !== "win32") expect(first.mode).toBe(0o700);
      expect(first.backendPresent).toBe(false);
      for (const item of observations) {
        expect(item.data).toBe(first.data);
        expect(item.cache).toBe(path.join(fixture, "provider-cache"));
      }
      if (initExit === 0) expect(observations[1]?.backendPresent).toBe(true);
      await expect(stat(first.data)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  },
);

describe("provider pins", () => {
  test("installs the local provider offline and retains direct discovery for other providers", async () => {
    const pin = await asuswrtProviderPin();
    const address = providerAddress(pin);
    const pathValue = Bun.env["PATH"];
    if (pathValue === undefined)
      throw new Error("PATH is required for OpenTofu");
    const fixture = await mkdtemp(path.join(tmpdir(), "tofu-local-provider-"));
    try {
      const goos = process.platform === "win32" ? "windows" : process.platform;
      const platform = `${goos}_${process.arch === "x64" ? "amd64" : process.arch}`;
      const mirrorRoot = path.join(fixture, "mirror");
      const providerDirectory = path.join(
        mirrorRoot,
        address,
        pin.version,
        platform,
      );
      await mkdir(providerDirectory, { recursive: true });
      const providerBasename = `terraform-provider-asuswrt_v${pin.version}${process.platform === "win32" ? ".exe" : ""}`;
      // Init installs this artifact; it must never execute or configure it.
      const providerFile = path.join(providerDirectory, providerBasename);
      await Bun.write(providerFile, "#!/bin/sh\nexit 73\n");
      await chmod(providerFile, 0o755);
      const cliConfig = path.join(fixture, "provider.tfrc");
      await Bun.write(
        cliConfig,
        asuswrtProviderInstallationConfig(mirrorRoot, address),
      );
      const requiredProviders: Record<
        string,
        { source: string; version: string }
      > = {
        asuswrt: { source: address, version: pin.version },
      };
      const writeConfiguration = async () =>
        await Bun.write(
          path.join(fixture, "main.tf.json"),
          JSON.stringify({
            terraform: { required_providers: requiredProviders },
          }),
        );
      const init = async () => {
        const child = Bun.spawn(
          [
            "tofu",
            `-chdir=${fixture}`,
            "init",
            "-backend=false",
            "-input=false",
          ],
          {
            env: {
              PATH: pathValue,
              HOME: fixture,
              TF_CLI_CONFIG_FILE: cliConfig,
              TF_IN_AUTOMATION: "true",
              CHECKPOINT_DISABLE: "1",
              HTTP_PROXY: "http://127.0.0.1:1",
              HTTPS_PROXY: "http://127.0.0.1:1",
              ALL_PROXY: "http://127.0.0.1:1",
              NO_PROXY: "",
            },
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            windowsHide: true,
          },
        );
        const [exitCode, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);
        return { exitCode, output: stdout + stderr };
      };
      await writeConfiguration();
      const local = await init();
      expect(local.exitCode, local.output).toBe(0);
      expect(
        await Bun.file(
          path.join(
            fixture,
            ".terraform/providers",
            address,
            pin.version,
            platform,
            providerBasename,
          ),
        ).exists(),
      ).toBe(true);

      requiredProviders["remote"] = {
        source: "registry.opentofu.org/fixture/not-local",
        version: "0.1.0",
      };
      await writeConfiguration();
      const remote = await init();
      expect(remote.exitCode, remote.output).not.toBe(0);
      expect(remote.output).toContain("fixture/not-local");
      expect(remote.output).toContain("127.0.0.1:1");
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  }, 15_000);

  test("builds the AsusWRT provider at the pinned version its stack requires", async () => {
    const pin = await asuswrtProviderPin();
    expect(providerAddress(pin)).toBe(
      "registry.opentofu.org/shepherdjerred/asuswrt",
    );
    // The stack's lock is not committed (it holds one platform's hash of a
    // locally built provider), so the stack's own requirement is the check.
    const configuration = await Bun.file(
      new URL("../../src/tofu/asuswrt/main.tf.json", import.meta.url),
    ).text();
    expect(configuration).toMatch(
      new RegExp(
        String.raw`"source":\s*"shepherdjerred/asuswrt",\s*"version":\s*"${pin.version}"`,
        "u",
      ),
    );
  });

  test("pins every provider once and reads what a lock file selected", async () => {
    const pins = await loadProviderPins();
    expect(requirePin(pins, "registry.terraform.io/alpaca744/discord")).toEqual(
      {
        registryUrl: "https://registry.terraform.io",
        source: "alpaca744/discord",
        version: "0.1.3",
        bindings: true,
      },
    );
    expect(() => requirePin(pins, "registry.opentofu.org/x/unknown")).toThrow(
      "has no pin",
    );
    expect(
      lockedProviders(
        'provider "registry.opentofu.org/a/b" {\n  version     = "1.2.3"\n  constraints = "~> 1.0"\n}\n\nprovider "registry.terraform.io/c/d" {\n  version = "0.1.0"\n}\n',
      ),
    ).toEqual([
      { address: "registry.opentofu.org/a/b", version: "1.2.3" },
      { address: "registry.terraform.io/c/d", version: "0.1.0" },
    ]);
  });
});

describe("service-account plan credentials (AI-892)", () => {
  const SERVICE_ACCOUNT_STACKS: readonly TofuStack[] = [
    "seaweedfs",
    "tailscale",
    "arr",
    "github",
    "cloudflare",
    "openai",
    "anthropic",
    "discord",
    "cloudflare-tokens",
    "dockerhub",
  ];

  const OPERATOR_ONLY_STACKS: readonly TofuStack[] = [
    "anthropic-federation",
    "argocd",
    "asuswrt",
    "backblaze",
    "dockerhub-tokens",
    "google",
    "application-secrets",
  ];

  test.each(SERVICE_ACCOUNT_STACKS)(
    "%s maps every required stack credential to an exact homelab-vault op:// reference",
    (stack) => {
      const envFile = buildServiceAccountEnvFile(stack);
      const lines = envFile.trimEnd().split("\n");
      const entries = new Map<string, string>();
      for (const line of lines) {
        const separator = line.indexOf("=");
        expect(separator).toBeGreaterThan(0);
        const name = line.slice(0, separator);
        const locator = line.slice(separator + 1);
        expect(locator).toMatch(
          new RegExp(String.raw`^op://${VAULT_ID}/[a-z0-9]+/[\w-]+$`, "u"),
        );
        entries.set(name, locator);
      }

      const definition = STACK_MANIFEST[stack];
      const objectSources =
        definition.secretObject === undefined
          ? []
          : Object.values(definition.secretObject.entries);
      const expectedSources = [
        ...new Set([
          ...STATE_SOURCES,
          ...definition.credentials.map(({ source }) => source),
          ...(definition.runnerCredentials ?? []),
          ...objectSources,
        ]),
      ].toSorted();

      expect([...entries.keys()].toSorted()).toEqual(expectedSources);
      expect(entries.has("DELIVERY_PLAN_ENCRYPTION_PASSPHRASE")).toBe(false);
    },
  );

  test.each(OPERATOR_ONLY_STACKS)(
    "rejects --service-account for operator-only stack %s",
    (stack) => {
      expect(() => buildServiceAccountEnvFile(stack)).toThrow(
        "--service-account is not available for operator-only stack",
      );
    },
  );

  test("builds the wrapper op run command and strips OP_SERVICE_ACCOUNT_TOKEN before re-entry", () => {
    expect(
      serviceAccountPlanCommand({
        repoRoot: "/repo",
        envFilePath: "/tmp/private/stack.env",
        stack: "seaweedfs",
        expectNoChanges: true,
        bunExecutable: "/usr/local/bin/bun",
        scriptPath: "/repo/packages/homelab/scripts/tofu/tofu-stack.ts",
      }),
    ).toEqual([
      path.join("/repo", "scripts/onepassword/with-service-account.sh"),
      "op",
      "run",
      "--env-file",
      "/tmp/private/stack.env",
      "--",
      "env",
      "-u",
      "OP_SERVICE_ACCOUNT_TOKEN",
      "/usr/local/bin/bun",
      "/repo/packages/homelab/scripts/tofu/tofu-stack.ts",
      "seaweedfs",
      "plan",
      "--expect-no-changes",
    ]);
    expect(
      serviceAccountPlanCommand({
        repoRoot: "/repo",
        envFilePath: "/tmp/private/stack.env",
        stack: "anthropic-federation",
        expectNoChanges: false,
        bunExecutable: "/usr/local/bin/bun",
        scriptPath: "/repo/packages/homelab/scripts/tofu/tofu-stack.ts",
      }),
    ).toEqual([
      path.join("/repo", "scripts/onepassword/with-service-account.sh"),
      "op",
      "run",
      "--env-file",
      "/tmp/private/stack.env",
      "--",
      "/usr/local/bin/bun",
      "/repo/packages/homelab/scripts/tofu/tofu-stack.ts",
      "anthropic-federation",
      "plan",
    ]);
  });

  test.skipIf(process.platform === "win32")(
    "runServiceAccountPlan writes a 0600 env file, invokes the wrapper, and removes scratch files",
    async () => {
      const fixture = await mkdtemp(path.join(tmpdir(), "tofu-sa-runner-"));
      try {
        const fakeHomelabRoot = path.join(fixture, "packages/homelab");
        const wrapperDir = path.join(fixture, "scripts/onepassword");
        const recordPath = path.join(fixture, "wrapper-record.json");
        await mkdir(fakeHomelabRoot, { recursive: true });
        await mkdir(wrapperDir, { recursive: true });
        const wrapperPath = path.join(wrapperDir, "with-service-account.sh");
        const helperPath = path.join(wrapperDir, "record.mjs");
        await Bun.write(
          helperPath,
          `import { readFileSync, statSync, writeFileSync } from "node:fs";\nconst envFile = process.argv[5];\nwriteFileSync(${JSON.stringify(recordPath)}, JSON.stringify({ argv: process.argv.slice(2), mode: statSync(envFile).mode & 0o777, hasGithub: readFileSync(envFile, "utf8").includes("TOFU_GITHUB_TOKEN=op://"), envFile }));\n`,
        );
        await Bun.write(
          wrapperPath,
          `#!/bin/sh\nexec "${process.execPath}" "${helperPath}" "$@"\n`,
        );
        await chmod(wrapperPath, 0o700);

        await runServiceAccountPlan({
          stack: "github",
          root: fakeHomelabRoot,
          scriptPath: "/synthetic/tofu-stack.ts",
          dryRun: true,
          expectNoChanges: false,
        });
        expect(await Bun.file(recordPath).exists()).toBe(false);

        await runServiceAccountPlan({
          stack: "github",
          root: fakeHomelabRoot,
          scriptPath: "/synthetic/tofu-stack.ts",
          dryRun: false,
          expectNoChanges: true,
        });
        const recorded = z
          .object({
            argv: z.array(z.string()),
            mode: z.number(),
            hasGithub: z.boolean(),
            envFile: z.string(),
          })
          .parse(await Bun.file(recordPath).json());
        expect(recorded.mode).toBe(0o600);
        expect(recorded.hasGithub).toBe(true);
        expect(recorded.argv.slice(-3)).toEqual([
          "github",
          "plan",
          "--expect-no-changes",
        ]);
        await expect(stat(recorded.envFile)).rejects.toMatchObject({
          code: "ENOENT",
        });
      } finally {
        await rm(fixture, { recursive: true, force: true });
      }
    },
  );
});

async function spawnFixtureGithubPlan(
  fixture: string,
  extraArgs: readonly string[] = [],
  extraEnv: Record<string, string> = {},
): Promise<{ output: string; exitCode: number }> {
  const child = Bun.spawn(
    [
      process.execPath,
      fileURLToPath(new URL("tofu-stack.ts", import.meta.url)),
      "github",
      "plan",
      ...extraArgs,
    ],
    {
      env: {
        PATH: `${fixture}${path.delimiter}${Bun.env["PATH"] ?? ""}`,
        TMPDIR: fixture,
        SEAWEEDFS_TOFU_STATE_ACCESS_KEY_ID: "fixture-state-id",
        SEAWEEDFS_TOFU_STATE_SECRET_ACCESS_KEY: "fixture-state-key",
        TOFU_GITHUB_TOKEN: "fixture-github-token",
        ...extraEnv,
      },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { output: stdout + stderr, exitCode };
}

describe("plan exit handling and CLI flags (AI-548)", () => {
  test("validates supported flags and restricts plan-only flags to plan", () => {
    expect(parseTofuStackFlags([], "validate")).toEqual({
      dryRun: false,
      expectNoChanges: false,
      serviceAccount: false,
    });
    expect(
      parseTofuStackFlags(
        ["--dry-run", "--expect-no-changes", "--service-account"],
        "plan",
      ),
    ).toEqual({
      dryRun: true,
      expectNoChanges: true,
      serviceAccount: true,
    });
    for (const action of ["validate", "apply"] as const) {
      expect(() =>
        parseTofuStackFlags(["--expect-no-changes"], action),
      ).toThrow("--expect-no-changes is only supported with the plan action.");
      expect(() => parseTofuStackFlags(["--service-account"], action)).toThrow(
        "--service-account is only supported with the plan action.",
      );
    }
    expect(() => parseTofuStackFlags(["--bogus"], "plan")).toThrow(
      "Unknown flag: --bogus",
    );
  });

  test("interpretPlanExit handles 0, 2 (default vs --expect-no-changes), and 1 (transient vs permanent)", () => {
    expect(() =>
      interpretPlanExit("github", STACK_MANIFEST.github, {
        exitCode: 0,
        stderr: "",
      }),
    ).not.toThrow();

    expect(() =>
      interpretPlanExit(
        "github",
        STACK_MANIFEST.github,
        { exitCode: 0, stderr: "" },
        true,
      ),
    ).not.toThrow();

    expect(() =>
      interpretPlanExit("github", STACK_MANIFEST.github, {
        exitCode: 2,
        stderr: "",
      }),
    ).not.toThrow();

    expect(() =>
      interpretPlanExit(
        "github",
        STACK_MANIFEST.github,
        { exitCode: 2, stderr: "" },
        true,
      ),
    ).toThrow("tofu plan detected changes for github (--expect-no-changes)");

    expect(() =>
      interpretPlanExit("github", STACK_MANIFEST.github, {
        exitCode: 1,
        stderr: "permanent configuration error",
      }),
    ).toThrow("tofu plan failed (exit 1)");

    expect(() =>
      interpretPlanExit("github", STACK_MANIFEST.github, {
        exitCode: 1,
        stderr: "Error: HTTP 503 Service Unavailable",
      }),
    ).toThrow(TransientError);

    // Platform stacks do not classify provider errors as transient retries.
    let platformError: unknown;
    try {
      interpretPlanExit("openai", STACK_MANIFEST.openai, {
        exitCode: 1,
        stderr: "Error: HTTP 503 Service Unavailable",
      });
    } catch (error) {
      platformError = error;
    }
    expect(platformError).toBeInstanceOf(Error);
    expect(platformError).not.toBeInstanceOf(TransientError);
  });

  test("plan --expect-no-changes exits non-zero when OpenTofu returns exit code 2", async () => {
    const fixture = await mkdtemp(path.join(tmpdir(), "tofu-expect-clean-"));
    try {
      await writeMockTofuExecutable(
        fixture,
        'const action = process.argv[3];\nprocess.exit(action === "init" ? 0 : 2);\n',
      );
      const { output, exitCode } = await spawnFixtureGithubPlan(fixture, [
        "--expect-no-changes",
      ]);
      expect(exitCode).not.toBe(0);
      expect(output).toContain(
        "tofu plan detected changes for github (--expect-no-changes)",
      );
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  }, 15_000);
});

function readerSession(name: string): boolean {
  return name === "OP_SERVICE_ACCOUNT_TOKEN";
}

function operatorSession(name: string): boolean {
  return name === "OP_ACCOUNT" || name === "OP_SERVICE_ACCOUNT_TOKEN";
}

function requestedFor(stack: TofuStack, has: (name: string) => boolean) {
  const requested: string[] = [];
  const environment = buildTofuEnvironment(
    stack,
    (name) => {
      requested.push(name);
      return `${name}-value`;
    },
    selectStackCredentials(stack, "plan", has),
  );
  return { requested: requested.toSorted(), environment };
}

describe("read-only plan credentials", () => {
  test("backblaze plans with the reader token and restricted B2 key instead of OP_ACCOUNT", () => {
    const { requested, environment } = requestedFor("backblaze", readerSession);
    expect(requested).toEqual(
      [
        ...STATE_SOURCES,
        "B2_APPLICATION_KEY_ID",
        "B2_APPLICATION_KEY",
        "OP_SERVICE_ACCOUNT_TOKEN",
        "TOFU_STATE_ENCRYPTION_PASSPHRASE",
      ].toSorted(),
    );
    expect(environment["OP_SERVICE_ACCOUNT_TOKEN"]).toBe(
      "OP_SERVICE_ACCOUNT_TOKEN-value",
    );
    expect(environment["OP_ACCOUNT"]).toBeUndefined();
  });

  test("google plans with the reader token and GOOGLE_CREDENTIALS instead of OP_ACCOUNT", () => {
    const { requested, environment } = requestedFor("google", readerSession);
    expect(requested).toEqual(
      [
        ...STATE_SOURCES,
        "GOOGLE_CREDENTIALS",
        "OP_SERVICE_ACCOUNT_TOKEN",
        "TOFU_STATE_ENCRYPTION_PASSPHRASE",
      ].toSorted(),
    );
    expect(environment["GOOGLE_CREDENTIALS"]).toBe("GOOGLE_CREDENTIALS-value");
    expect(environment["OP_ACCOUNT"]).toBeUndefined();
  });

  test.each(["backblaze", "google"] as const)(
    "%s keeps operator credentials whenever OP_ACCOUNT is present",
    (stack) => {
      const { requested, environment } = requestedFor(stack, operatorSession);
      expect(requested).toContain("OP_ACCOUNT");
      expect(requested).not.toContain("OP_SERVICE_ACCOUNT_TOKEN");
      expect(requested).not.toContain("GOOGLE_CREDENTIALS");
      expect(environment["OP_SERVICE_ACCOUNT_TOKEN"]).toBeUndefined();
    },
  );

  test.each(["backblaze", "google"] as const)(
    "%s apply never uses the read-only credentials",
    (stack) => {
      expect(selectStackCredentials(stack, "apply", readerSession)).toBe(
        STACK_MANIFEST[stack].credentials,
      );
    },
  );

  test("only backblaze and google declare read-only plan credentials", () => {
    expect(
      STACKS.filter(
        (stack) => STACK_MANIFEST[stack].readOnlyPlanCredentials !== undefined,
      ),
    ).toEqual(["backblaze", "google"]);
    for (const stack of STACKS) {
      expect(selectStackCredentials(stack, "plan", readerSession)).toBe(
        STACK_MANIFEST[stack].readOnlyPlanCredentials ??
          STACK_MANIFEST[stack].credentials,
      );
    }
  });
});
