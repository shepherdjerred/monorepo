import { expect, test } from "vitest";
import { z } from "zod";
import { imageRegistry } from "@shepherdjerred/version-catalog/image-registry";
import {
  ProviderBlocksSchema,
  ResourcesSchema,
  VariablesSchema,
  VersionedTerraformSchema,
  enforcedEncryption,
  useSynthesizedApp,
} from "#src/testing.ts";

const DockerhubSchema = z.looseObject({
  terraform: VersionedTerraformSchema,
  provider: ProviderBlocksSchema,
  variable: VariablesSchema,
  locals: z.strictObject({
    images: z.string(),
    registry: z.unknown(),
  }),
  resource: ResourcesSchema,
  moved: z.array(z.strictObject({ from: z.string(), to: z.string() })),
  removed: z.array(
    z.strictObject({
      from: z.string(),
      lifecycle: z.strictObject({ destroy: z.boolean() }),
    }),
  ),
});

const DockerhubTokensSchema = z.looseObject({
  terraform: VersionedTerraformSchema,
  provider: ProviderBlocksSchema,
  variable: VariablesSchema,
  data: ResourcesSchema,
  resource: ResourcesSchema,
  output: z.record(z.string(), z.record(z.string(), z.unknown())),
});

const readStack = useSynthesizedApp();
const dockerhub = () => readStack("dockerhub", DockerhubSchema);
const dockerhubTokens = () =>
  readStack("dockerhub-tokens", DockerhubTokensSchema);

test("dockerhub synthesizes protected catalog repositories and public charts bootstrap", () => {
  const { locals, resource } = dockerhub();

  expect(locals.registry).toEqual(imageRegistry);
  expect(locals.images).toBe(
    "${{ for image in local.registry.images : image.name => image }}",
  );
  expect(Object.keys(resource)).toEqual(["docker_hub_repository"]);
  expect(
    Object.keys(resource["docker_hub_repository"] ?? {}).toSorted(),
  ).toEqual(["charts_bootstrap", "image"]);

  expect(resource["docker_hub_repository"]?.["image"]).toEqual({
    for_each: "${local.images}",
    namespace: "${local.registry.namespace}",
    name: "${each.key}",
    description: "First-party ${each.key} image from shepherdjerred/monorepo",
    private: '${(each.value.visibility == "private")}',
    lifecycle: {
      prevent_destroy: true,
      precondition: [
        {
          condition:
            '${(((local.registry.registry == "docker.io") && (local.registry.namespace == "shepherdjerred")) && contains(["private", "public"], each.value.visibility))}',
          error_message:
            "Docker Hub repositories require the declared personal namespace and explicit visibility.",
        },
      ],
    },
  });

  expect(resource["docker_hub_repository"]?.["charts_bootstrap"]).toEqual({
    namespace: "${local.registry.namespace}",
    name: "charts-bootstrap",
    description:
      "Bootstrap Helm chart for first-party charts registry from shepherdjerred/monorepo",
    private: false,
    lifecycle: { prevent_destroy: true },
  });
});

test("dockerhub retires removed repositories without destroying them", () => {
  const { moved, removed } = dockerhub();

  const retired = [
    ["trmnl-dashboard", "retired_trmnl_dashboard"],
    ["brim-service", "retired_brim_service"],
    ["hn", "retired_hn"],
  ] as const;

  expect(moved).toEqual(
    retired.map(([key, target]) => ({
      from: `docker_hub_repository.image["${key}"]`,
      to: `docker_hub_repository.${target}`,
    })),
  );
  expect(removed).toEqual(
    retired.map(([, target]) => ({
      from: `docker_hub_repository.${target}`,
      lifecycle: { destroy: false },
    })),
  );
});

function expectEncryptedDockerStack(
  stack: Pick<
    z.infer<typeof DockerhubSchema>,
    "terraform" | "provider" | "variable"
  >,
): void {
  expect(stack.provider["docker"]).toEqual([{}]);
  expect(Object.keys(stack.variable)).toEqual([
    "tofu_state_encryption_passphrase",
  ]);
  expect(stack.variable["tofu_state_encryption_passphrase"]).toMatchObject({
    sensitive: true,
    type: "string",
    validation: [
      {
        condition: "${(length(var.tofu_state_encryption_passphrase) >= 16)}",
      },
    ],
  });
  expect(stack.terraform.encryption).toEqual(enforcedEncryption());
  expect(stack.terraform.required_providers).toEqual({
    docker: { source: "docker/docker", version: "0.8.0" },
  });
  expect(stack.terraform.required_version).toBe(">= 1.11.0");
}

test("dockerhub encrypts state and plans and keeps its lock constraints", () => {
  const stack = dockerhub();
  expectEncryptedDockerStack(stack);
  expect(stack).not.toHaveProperty("import");
});

test("dockerhub-tokens enforces least-privilege scopes and operator precondition", () => {
  const { data, resource, output } = dockerhubTokens();

  expect(data["docker_access_tokens"]).toEqual({ account: {} });
  expect(data["docker_login"]).toEqual({
    operator: { depends_on: ["data.docker_access_tokens.account"] },
  });

  expect(Object.keys(resource)).toEqual(["docker_access_token"]);
  const automation = z
    .strictObject({
      for_each: z.record(
        z.string(),
        z.strictObject({ scopes: z.array(z.string()).min(1) }),
      ),
      token_label: z.string(),
      scopes: z.string(),
      lifecycle: z.strictObject({
        prevent_destroy: z.literal(true),
        precondition: z.array(
          z.strictObject({
            condition: z.string(),
            error_message: z.string(),
          }),
        ),
      }),
    })
    .parse(resource["docker_access_token"]?.["automation"]);

  expect(automation.for_each).toEqual({
    management: { scopes: ["repo:read", "repo:write", "repo:admin"] },
    publisher: { scopes: ["repo:read", "repo:write"] },
    reader: { scopes: ["repo:read"] },
    renovate: { scopes: ["repo:read"] },
  });
  expect(automation.token_label).toBe("homelab-${each.key}");
  expect(automation.scopes).toBe("${each.value.scopes}");
  expect(automation.lifecycle.precondition).toEqual([
    {
      condition: '${(data.docker_login.operator.username == "shepherdjerred")}',
      error_message:
        "Sign into Docker Desktop as shepherdjerred before managing homelab tokens.",
    },
  ]);

  expect(Object.keys(output)).toEqual(["credentials"]);
  expect(output["credentials"]).toMatchObject({ sensitive: true });
});

test("dockerhub-tokens encrypts state and plans and keeps its lock constraints", () => {
  const stack = dockerhubTokens();
  expectEncryptedDockerStack(stack);
  expect(stack).not.toHaveProperty("import");
  expect(stack).not.toHaveProperty("moved");
  expect(stack).not.toHaveProperty("removed");
});
