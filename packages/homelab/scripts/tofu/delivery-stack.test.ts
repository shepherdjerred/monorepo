import { afterEach, expect, test, vi } from "vitest";
import { TOFU_STACK_POLICIES } from "@shepherdjerred/ops-model/platform-policy.ts";
import { stat } from "node:fs/promises";
import path from "node:path";
import { TOFU_STACK_ROOT } from "./tofu-external-files.ts";
import {
  withDeliveryTofuStack,
  deliveryTofuChanges,
  privateProviderJson,
} from "./delivery-stack.ts";
afterEach(() => vi.unstubAllEnvs());
test("malformed private provider JSON never appears in syntax failure diagnostics", () => {
  const privateValue = "fixture-sensitive-provider-value";
  expect(() => privateProviderJson(privateValue)).toThrow(
    "raw output withheld",
  );
  try {
    privateProviderJson(privateValue);
  } catch (error) {
    expect(String(error)).not.toContain(privateValue);
  }
});
test("rejects operator-only and validation-only stacks before resolving any credentials", async () => {
  for (const stack of [
    "argocd",
    "backblaze",
    "dockerhub-tokens",
    "google",
    "application-secrets",
    "unknown",
  ])
    await expect(
      withDeliveryTofuStack(stack, async () => {
        throw new Error("Rejected stacks must not reach effect admission");
      }),
    ).rejects.toThrow();
});
test("saved execution uses native locks, private disposable state, and only provider/state credentials", async () => {
  for (const key of [
    "SEAWEEDFS_TOFU_STATE_ACCESS_KEY_ID",
    "SEAWEEDFS_TOFU_STATE_SECRET_ACCESS_KEY",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_API_TOKEN",
  ])
    vi.stubEnv(key, "fixture-provider-value");
  vi.stubEnv("DELIVERY_EXECUTOR_TOKEN", "fixture-api-must-not-reach-provider");
  vi.stubEnv(
    "OP_SERVICE_ACCOUNT_TOKEN",
    "fixture-vault-must-not-reach-provider",
  );
  const seen: string[][] = [];
  let directory = "";
  await withDeliveryTofuStack(
    "cloudflare",
    async (context) => {
      directory = context.workspace;
      const metadata = await stat(directory);
      if (process.platform !== "win32") expect(metadata.mode & 0o077).toBe(0);
      expect(await context.state()).toEqual({ lineage: "original", serial: 4 });
      await context.command([
        "apply",
        "-input=false",
        "-lock-timeout=5m",
        "/private/plan.tfplan",
      ]);
    },
    async (command, environment) => {
      expect(environment["DELIVERY_EXECUTOR_TOKEN"]).toBeUndefined();
      expect(environment["OP_SERVICE_ACCOUNT_TOKEN"]).toBeUndefined();
      expect(environment["CLOUDFLARE_API_TOKEN"]).toBe(
        "fixture-provider-value",
      );
      expect(environment["AWS_ACCESS_KEY_ID"]).toBe("fixture-provider-value");
      seen.push([...command]);
      return {
        stdout: JSON.stringify({
          lineage: "original",
          serial: 4,
          secret: "never returned",
        }),
        exitCode: 0,
      };
    },
  );
  expect(seen.map((command) => command.slice(2))).toEqual([
    ["init", "-input=false", "-lockfile=readonly"],
    ["state", "pull"],
    ["apply", "-input=false", "-lock-timeout=5m", "/private/plan.tfplan"],
  ]);
  await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
});
test("an extracted archive runs the stack at its repository-relative path", async () => {
  for (const key of [
    "SEAWEEDFS_TOFU_STATE_ACCESS_KEY_ID",
    "SEAWEEDFS_TOFU_STATE_SECRET_ACCESS_KEY",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_API_TOKEN",
  ])
    vi.stubEnv(key, "fixture-provider-value");
  const seen: string[] = [];
  await withDeliveryTofuStack(
    "cloudflare",
    async () => {
      // The effect only needs the resolved stack directory.
    },
    async (command) => {
      seen.push(command[1] ?? "");
      return { stdout: "", exitCode: 0 };
    },
    { directory: "/workspace/stack" },
  );
  expect(seen).toEqual([
    `-chdir=${path.join("/workspace/stack", TOFU_STACK_ROOT, "cloudflare")}`,
  ]);
});
test("the GitHub stack reaches the native plan without scanning retired PR statuses", async () => {
  vi.stubEnv("SEAWEEDFS_TOFU_STATE_ACCESS_KEY_ID", "fixture-state-access-key");
  vi.stubEnv("SEAWEEDFS_TOFU_STATE_SECRET_ACCESS_KEY", "fixture-state-secret");
  vi.stubEnv("TOFU_GITHUB_TOKEN", "fixture-github-provider-token");
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected GitHub preflight request"));
  const commands: string[][] = [];
  try {
    await withDeliveryTofuStack(
      "github",
      async (context) => {
        await context.command(["plan", "-input=false"]);
      },
      async (command, environment) => {
        expect(environment["TF_VAR_github_token"]).toBe(
          "fixture-github-provider-token",
        );
        commands.push(command.slice(2));
        return { stdout: "", exitCode: 0 };
      },
    );
    expect(commands).toEqual([
      ["init", "-input=false", "-lockfile=readonly"],
      ["plan", "-input=false"],
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    fetchSpy.mockRestore();
  }
});
async function effect() {
  // Only the resolved environment matters here.
}
test("an archived platform stack takes its desired state from the frozen configuration, never the archive", async () => {
  for (const key of [
    "SEAWEEDFS_TOFU_STATE_ACCESS_KEY_ID",
    "SEAWEEDFS_TOFU_STATE_SECRET_ACCESS_KEY",
    "ANTHROPIC_ADMIN_API_KEY",
    "TOFU_STATE_ENCRYPTION_PASSPHRASE",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_API_TOKEN",
  ])
    vi.stubEnv(key, "fixture-provider-value");
  const committed = await Bun.file(
    `${import.meta.dirname}/../../src/tofu/anthropic/desired-state.json`,
  ).text();
  const environments: Record<string, string>[] = [];
  const runner = async (
    _command: readonly string[],
    environment: Record<string, string>,
  ) => {
    environments.push(environment);
    return { stdout: "", exitCode: 0 };
  };
  await withDeliveryTofuStack("anthropic", effect, runner);
  await withDeliveryTofuStack("anthropic", effect, runner, {
    directory: "/workspace/stack",
    desiredState: committed,
  });
  const [checkout, archived] = environments;
  expect(archived?.["TF_VAR_anthropic_api_keys"]).toBeDefined();
  expect(archived?.["TF_VAR_anthropic_api_keys"]).toBe(
    checkout?.["TF_VAR_anthropic_api_keys"],
  );
  await expect(
    withDeliveryTofuStack("anthropic", effect, runner, {
      directory: "/workspace/stack",
    }),
  ).rejects.toThrow("lacks its frozen configuration's desired-state.json");
  await expect(
    withDeliveryTofuStack("cloudflare", effect, runner, {
      directory: "/workspace/stack",
      desiredState: committed,
    }),
  ).rejects.toThrow("has no platform desired state");
});
test("anthropic-federation stays refused while operator-only and exchanges the projected JWT into an in-memory ANTHROPIC_AUTH_TOKEN once reviewed-plan is enabled", async () => {
  await expect(
    withDeliveryTofuStack("anthropic-federation", effect, async () => {
      throw new Error("should not run while operator-only");
    }),
  ).rejects.toThrow("no Delivery execution capability");
  for (const key of [
    "SEAWEEDFS_TOFU_STATE_ACCESS_KEY_ID",
    "SEAWEEDFS_TOFU_STATE_SECRET_ACCESS_KEY",
    "ANTHROPIC_ADMIN_API_KEY",
    "OP_SERVICE_ACCOUNT_TOKEN",
    "TOFU_STATE_ENCRYPTION_PASSPHRASE",
    "ANTHROPIC_ADMIN_ORGANIZATION_ID",
    "ANTHROPIC_ADMIN_FEDERATION_RULE_ID",
    "ANTHROPIC_ADMIN_SERVICE_ACCOUNT_ID",
  ])
    vi.stubEnv(key, `fixture-${key}`);
  const seenEnvs: Record<string, string>[] = [];
  const originalPolicy = TOFU_STACK_POLICIES["anthropic-federation"];
  TOFU_STACK_POLICIES["anthropic-federation"] = {
    mode: "reviewed-plan",
    prerequisites: [],
  };
  try {
    await withDeliveryTofuStack(
      "anthropic-federation",
      effect,
      async (_command, environment) => {
        seenEnvs.push(environment);
        return { stdout: "", exitCode: 0 };
      },
      {
        anthropicFederationAuth: {
          readIdentityToken: async () => "projected-admin-jwt",
          fetch: async () =>
            Response.json(
              {
                access_token: "minted-org-admin-token",
                expires_in: 600,
              },
              { status: 200 },
            ),
        },
      },
    );
  } finally {
    TOFU_STACK_POLICIES["anthropic-federation"] = originalPolicy;
  }
  expect(seenEnvs).toHaveLength(1);
  expect(seenEnvs[0]?.["ANTHROPIC_AUTH_TOKEN"]).toBe("minted-org-admin-token");
  expect(seenEnvs[0]?.["OP_SERVICE_ACCOUNT_TOKEN"]).toBe(
    "fixture-OP_SERVICE_ACCOUNT_TOKEN",
  );
  expect(seenEnvs[0]?.["ANTHROPIC_ADMIN_API_KEY"]).toBe(
    "fixture-ANTHROPIC_ADMIN_API_KEY",
  );
  expect(seenEnvs[0]?.["ANTHROPIC_ADMIN_ORGANIZATION_ID"]).toBeUndefined();
  expect(seenEnvs[0]?.["ANTHROPIC_ADMIN_FEDERATION_RULE_ID"]).toBeUndefined();
  expect(seenEnvs[0]?.["ANTHROPIC_ADMIN_SERVICE_ACCOUNT_ID"]).toBeUndefined();
  expect(Bun.env["ANTHROPIC_AUTH_TOKEN"]).toBeUndefined();
});
test("public review counts replacement once and reject unknown provider actions", () => {
  expect(
    deliveryTofuChanges({
      resource_changes: [
        { change: { actions: ["create"] } },
        { change: { actions: ["delete", "create"] } },
        { change: { actions: ["update"] } },
        { change: { actions: ["delete"] } },
        { change: { actions: ["no-op"], importing: { id: "existing" } } },
      ],
    }),
  ).toEqual({ create: 1, replace: 1, update: 1, delete: 1, import: 1 });
  expect(() =>
    deliveryTofuChanges({
      resource_changes: [{ change: { actions: ["unknown"] } }],
    }),
  ).toThrow();
});
