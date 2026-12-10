import { expect, test } from "@playwright/test";
import { DeploymentDetailSchema } from "#shared/contract.ts";
import {
  confirm,
  expectNoHorizontalOverflow,
  mainNav,
  openDeployment,
} from "./helpers.ts";
import { routeProcedure } from "./trpc.ts";

test("quarantined Minecraft release keeps retry blocked without a restore procedure", async ({
  page,
}) => {
  await openDeployment(page, "minecraft/tsmc", { status: "failed" });
  const main = page.getByRole("main");
  await expect(main).toContainText("Operator recovery is required");
  await expect(
    main.getByRole("heading", { name: "Original server recovery" }),
  ).toHaveCount(0);
  await expect(main).not.toContainText("toolkit deploy minecraft recover");
  await expect(
    main.getByRole("button", { name: "Retry as a new deployment" }),
  ).toBeDisabled();
  await expectNoHorizontalOverflow(page);
});

test("routine Minecraft restart keeps the ordinary lock notice without preservation-controller instructions", async ({
  page,
}) => {
  // A per-test UI fixture leaves the real shared legacy quarantine unchanged.
  await routeProcedure(page, "deployment.detail", () => ({
    real: true,
    transform: (served) => {
      const detail = DeploymentDetailSchema.parse(served);
      if (detail.environment.id !== "minecraft/tsmc") return detail;
      if (
        detail.pipeline.definition.kind !== "argocd" ||
        !detail.pipeline.definition.minecraftUpgrade
      )
        throw new Error("Expected the specialized Minecraft fixture");
      detail.pipeline.definition.minecraftUpgrade.releaseMode =
        "retained-volume-restart";
      detail.pipeline.id = "minecraft-tsmc/2";
      detail.deployment.pipelineRevisionId = "minecraft-tsmc/2";
      detail.environment.pipelineRevisionId = "minecraft-tsmc/2";
      detail.minecraftRecoveries = [];
      detail.stages = [];
      return detail;
    },
  }));
  await openDeployment(page, "minecraft/tsmc", { status: "failed" });
  const detail = page.getByRole("main");
  await expect(detail).toContainText("Operator recovery is required");
  await expect(
    detail.getByRole("heading", { name: "Original server recovery" }),
  ).toHaveCount(0);
  await expect(detail).not.toContainText("toolkit deploy minecraft recover");
  await expect(
    detail.getByRole("button", { name: "Retry as a new deployment" }),
  ).toBeDisabled();
});

test("select an immutable release, inspect queued execution, and cancel safely", async ({
  page,
}) => {
  await page.goto("/pipelines");
  await page
    .getByRole("row")
    .filter({ has: page.getByRole("link", { name: "Arcade", exact: true }) })
    .getByRole("link", { name: /prod/u })
    .click();
  await expect(page).toHaveURL(/\/environments\/arcade\/prod$/u);
  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", { level: 1, name: "arcade/prod" }),
  ).toBeVisible();
  await expect(main).toContainText("No runtime observation");
  await expect(main).toContainText("Unknown");
  // Nothing is released here yet: the state leads the page, then the release action.
  await expect(main.locator("[data-page-header]")).toContainText(
    "Nothing accepted yet · Deploys automatically · generation 0 · Nothing in flight",
  );
  await expect(main.locator('[data-notice="environment"]')).toHaveCount(0);
  await expect(main.getByRole("region").first()).toHaveAccessibleName(
    "Release state",
  );
  await expect(main.getByRole("region").nth(2)).toHaveAccessibleName(
    "Request a release",
  );
  await main
    .getByRole("combobox", { name: "Version set", exact: true })
    .selectOption({ index: 1 });
  await expect(
    main.getByRole("heading", { name: "Component changes" }),
  ).toBeVisible();
  await main
    .getByRole("button", { name: "Request deployment", exact: true })
    .click();
  await expect(main.getByText("queued", { exact: true })).toBeVisible();
  await expect(main).toContainText("No verification evidence recorded");
  // The summary line keeps a space between its status, kind, release and requester.
  await expect(main.locator("[data-page-header]")).toContainText(
    /queued deploy .+ requested by \S+/u,
  );
  await main.getByRole("button", { name: "Request cancellation" }).click();
  await confirm(page, "Request cancellation");
  await expect(main.getByText("canceled", { exact: true })).toBeVisible();
  // The button left with its action done; the focus it held moves to the
  // page heading instead of falling to the document.
  await expect(
    main.getByRole("button", { name: "Request cancellation" }),
  ).toHaveCount(0);
  await expect(page.locator("#main-heading")).toBeFocused();
  const nav = await mainNav(page);
  await nav.getByRole("link", { name: "Artifacts" }).click();
  await expect(
    page.getByRole("heading", { name: "Build qualification" }),
  ).toBeVisible();
});

test("incoming identity headers cannot override the trusted proxy actor", async ({
  request,
}) => {
  const response = await request.get("/api/v1/identity", {
    headers: { "tailscale-user-login": "spoofed@example.com" },
  });
  expect(response.ok()).toBe(true);
  expect(await response.json()).toMatchObject({
    id: "operator@example.com",
    kind: "human",
  });
});

test("Prometheus reads the seeded record and the browser's tRPC calls by procedure", async ({
  page,
  request,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const response = await request.get("/metrics");
  expect(response.status()).toBe(200);
  const metrics = await response.text();
  expect(metrics).toContain('delivery_monitor_state{environment="feeds/prod"');
  expect(metrics).toMatch(
    /delivery_http_requests_total\{method="GET",route="\/trpc\/hub\.grid",status="200"\} [1-9]/u,
  );
});
