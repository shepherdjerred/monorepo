import { expect, test } from "@playwright/test";
import { DeploymentDetailSchema } from "#shared/contract.ts";
import { DeploymentDetailV2Schema } from "#shared/model/contract.ts";
import { expectNoHorizontalOverflow, openDeployment } from "./helpers.ts";

test("controller upgrade shows original cross-owner image and independent chart inputs", async ({
  page,
}, info) => {
  const selected = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      /\/api\/v1\/deployments\/[^/]+$/u.test(new URL(response.url()).pathname),
  );
  await openDeployment(page, "delivery-control-plane/prod");
  const response = await selected;
  const frozen = DeploymentDetailSchema.parse(await response.json());
  expect(frozen.environment.acceptedDeploymentId).toBeNull();
  expect(frozen.deployment.controlPlaneSnapshot).toMatchObject({
    priorSelectionManaged: true,
    previousArtifact: { id: "controller/image/101" },
    nextArtifact: { id: "controller/image/102" },
    priorChartArtifact: { id: "controller/chart/103" },
    chartArtifact: { id: "controller/chart/104" },
  });
  const main = page.getByRole("main");
  // A queued deployment folds its frozen inputs; the upgrade opens on request.
  const upgrade = main.getByRole("heading", {
    name: "Independent control-plane upgrade",
  });
  await expect(upgrade).toBeHidden();
  await main
    .getByRole("region", { name: "Frozen inputs" })
    .getByText("Control-plane upgrade", { exact: true })
    .click();
  await expect(upgrade).toBeVisible();
  await expect(main).toContainText("controller/image/101");
  await expect(main).toContainText("controller/image/102");
  await expect(main).toContainText("Owner temporal");
  await expect(main).toContainText("controller/chart/104");
  await expect(main).toContainText(
    "Prior source includes the exact Helm image parameter.",
  );
  await expect(main).toContainText(
    "Independent native verification must prove the frozen original selection before replacement.",
  );
  await page.screenshot({
    path: info.outputPath("control-plane.png"),
    fullPage: true,
  });
  await expectNoHorizontalOverflow(page);
});

test("archived recovery receipts render without current stack policy or approval controls", async ({
  page,
}) => {
  await page.route("**/api/v1/deployments/*", async (route) => {
    const response = await route.fetch();
    const detail = DeploymentDetailV2Schema.parse(await response.json());
    const [intent] = detail.platformRecoveries;
    if (intent?.planReceipt === undefined || intent.planReceipt === null)
      throw new Error("Expected a saved recovery plan in the fixture");
    await route.fulfill({
      response,
      json: {
        ...detail,
        deployment: { ...detail.deployment, recoveryRequired: false },
        platformRecoveries: [
          {
            ...intent,
            planReceipt: { ...intent.planReceipt, stack: "posthog" },
            status: "succeeded",
            finishedAt: intent.planReceipt.expiresAt,
            planApproval: null,
          },
        ],
      },
    });
  });
  await openDeployment(page, "gitops/tofu:discord", { status: "failed" });
  const main = page.getByRole("main");
  await expect(main).toContainText("Recovery plan digest");
  await expect(main).toContainText("disposable-state");
  await expect(
    main.getByRole("button", { name: "Approve exact recovery plan" }),
  ).toHaveCount(0);
  await expect(
    main.getByRole("button", { name: "Reject recovery plan" }),
  ).toHaveCount(0);
});

// Runs before the approval below, which settles the discord plan on a phone.
test("each recovery decision sends the exact plan fingerprint, the decision and the trimmed reason", async ({
  page,
}) => {
  const selected = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      /\/api\/v1\/deployments\/[^/]+$/u.test(new URL(response.url()).pathname),
  );
  await openDeployment(page, "gitops/tofu:discord", { status: "failed" });
  const response = await selected;
  const detail = DeploymentDetailSchema.parse(await response.json());
  const [intent] = detail.platformRecoveries;
  if (intent?.planFingerprint === undefined || intent.planFingerprint === null)
    throw new Error("A pending recovery plan is seeded for discord");
  const sent: unknown[] = [];
  await page.route("**/api/v1/platform-recovery/*/approve", async (route) => {
    const body: unknown = route.request().postDataJSON();
    sent.push({ path: new URL(route.request().url()).pathname, body });
    await route.abort("failed");
  });
  const main = page.getByRole("main");
  await main
    .getByRole("textbox", { name: "Recovery approval reason" })
    .fill("  Reviewed the exact recovery plan  ");
  await main
    .getByRole("button", { name: "Approve exact recovery plan" })
    .click();
  await expect.poll(() => sent.length).toBe(1);
  await main.getByRole("button", { name: "Reject recovery plan" }).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent).toEqual(
    (["approved", "rejected"] as const).map((decision) => ({
      path: `/api/v1/platform-recovery/${encodeURIComponent(intent.id)}/approve`,
      body: {
        planFingerprint: intent.planFingerprint,
        decision,
        reason: "Reviewed the exact recovery plan",
      },
    })),
  );
});

test("human recovery approval binds the exact saved plan and leaves the original result failed", async ({
  page,
}, info) => {
  const stack = info.project.name === "mobile" ? "discord" : "anthropic";
  await openDeployment(page, `gitops/tofu:${stack}`, { status: "failed" });
  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", {
      name: "Independent infrastructure recovery",
    }),
  ).toBeVisible();
  await expect(main).toContainText("Recovery plan digest");
  await expect(main).toContainText("disposable-state");
  await expect(main).toContainText("Serial 7");
  const approve = main.getByRole("button", {
    name: "Approve exact recovery plan",
  });
  await expect(approve).toBeDisabled();
  await main
    .getByRole("textbox", { name: "Recovery approval reason" })
    .fill(
      "Reviewed exact native Job, state serial and immutable recovery plan digest",
    );
  await page.screenshot({
    path: info.outputPath("recovery-plan.png"),
    fullPage: true,
  });
  await approve.click();
  await expect(main).toContainText("Plan approved by operator@example.com");
  await expect(main.getByText("failed", { exact: true })).toBeVisible();
  await expect(
    main.getByRole("button", { name: "Retry as a new deployment" }),
  ).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});
