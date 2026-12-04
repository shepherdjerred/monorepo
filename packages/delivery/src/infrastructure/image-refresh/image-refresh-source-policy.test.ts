import { expect, test } from "vitest";
import services from "@shepherdjerred/ops-model/services.json" with { type: "json" };
import catalog from "@shepherdjerred/ops-model/catalog-document.json" with { type: "json" };
import targets from "@shepherdjerred/ops-model/image-targets.json" with { type: "json" };
import { createImageRefreshSourcePolicy } from "./image-refresh-source-policy.ts";
const registry = () => Promise.resolve("v2" as const);

test("accepts only the deployed ownership policy at the exact requested revision", async () => {
  const revision = "a".repeat(40);
  const seen: string[] = [];
  const reader = createImageRefreshSourcePolicy({
    githubToken: "test",
    registry: async () => "v2",
    fetch: async (input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      seen.push(url);
      const body = url.includes("image-targets.json")
        ? targets
        : url.includes("services.json")
          ? services
          : catalog;
      return Response.json(body);
    },
  });
  const policy = await reader(revision);
  expect(policy.targets).toContain("delivery");
  expect(policy.targets).toContain("redlib");
  expect(policy.owners.registry).toBe("v2");
  expect(seen).toHaveLength(3);
  expect(seen.every((url) => url.endsWith(`?ref=${revision}`))).toBe(true);
});

test("refuses changed policy, missing credentials, and failed source reads", async () => {
  const revision = "a".repeat(40);
  await expect(
    createImageRefreshSourcePolicy({ githubToken: undefined, registry })(
      revision,
    ),
  ).rejects.toThrow("credentials");
  await expect(
    createImageRefreshSourcePolicy({
      githubToken: "test",
      registry,
      fetch: async () => Response.json({}),
    })(revision),
  ).rejects.toThrow("differs");
  await expect(
    createImageRefreshSourcePolicy({
      githubToken: "test",
      registry,
      fetch: async () => new Response(null, { status: 503 }),
    })(revision),
  ).rejects.toThrow("unavailable");
});
