import { expect, test, type Page } from "@playwright/test";
import { DeploymentSchema } from "#shared/contract.ts";
import {
  DeploymentPageSchema,
  EnvironmentDetailSchema,
} from "#shared/hub/hub-contract.ts";
import { api, expectNoHorizontalOverflow, openOverview } from "./helpers.ts";
import {
  APPLIED_REQUEST,
  HELD_PROD,
  IDLE_FAILED,
  IDLE_FAILED_REQUEST,
  INTERRUPTED,
  INTERRUPTED_REQUEST,
  APPLY_SAFETY_TRACE,
  TRACED_REQUEST,
  READ_BACK_APPLICATION,
  RECOVERY_PROD,
  REFUSAL,
  REFUSED_REQUEST,
  SUPERSEDED_REQUEST,
} from "./model-recovery.ts";

// Served by e2e/model-server.ts: Streambot prod accepted r3 after r2 failed,
// then r4 failed twice in a row, the second time with its sync outliving the
// executor until recovery read it back as Succeeded. ArgoCD reports r4's
// image running, and nothing accepted r4.

async function deploymentId(
  page: Page,
  requestId: string,
  environmentId = RECOVERY_PROD,
) {
  const { items } = await api(
    page,
    `/api/v1/deployments?environmentId=${encodeURIComponent(environmentId)}`,
    DeploymentPageSchema,
  );
  const found = items.find((item) => item.requestId === requestId);
  if (found === undefined) throw new Error(`seeded ${requestId}`);
  return found.id;
}

test("every page states what recovery read back, never the executor's stale words", async ({
  page,
}) => {
  const attention = await openOverview(page);
  const failing = attention
    .getByRole("listitem")
    .filter({ hasText: "prod is failing repeatedly" });
  // A readback of Succeeded is never the reason: the step the deployment ended on is.
  await expect(failing).toContainText(
    "The last 2 deployments failed, the newest with: Step step-sync was still running when the deployment ended. Nothing newer is queued.",
  );
  await expect(failing).not.toContainText("phase Succeeded");
  await expect(attention).not.toContainText("may still be active");

  await page.goto("/pipelines");
  await expect(page.getByRole("main")).toContainText("is failing repeatedly");
  await expect(page.getByRole("main")).not.toContainText("may still be active");
  await expect(page.getByRole("main")).not.toContainText(
    "it ended in phase Succeeded",
  );

  await page.goto("/activity?action=deployment.failed");
  await expect(page.getByRole("main")).toContainText(
    "Step step-sync was still running when the deployment ended",
  );
  await expect(page.getByRole("main")).not.toContainText("may still be active");
  await expect(page.getByRole("main")).not.toContainText(
    "it ended in phase Succeeded",
  );

  await page.goto("/pipelines/streambot");
  const prod = page.getByRole("region", { name: "prod", exact: true });
  await expect(prod).toContainText(
    "interrupted · recovery read back phase Succeeded",
  );
  await expect(prod).not.toContainText("may still be active");
  await expect(prod).not.toContainText("outcome unknown");
});

test("a release recovery read back as applied says so, and that Delivery never accepted it", async ({
  page,
}) => {
  await page.goto(`/deployments/${await deploymentId(page, APPLIED_REQUEST)}`);
  const main = page.getByRole("main");
  await expect(
    main.locator("[data-page-header]").getByRole("status"),
  ).toHaveText(/failed · applied, not accepted$/u);
  const why = main.getByRole("region", { name: "Why it failed" });
  // The step it ended on leads; what recovery found is folded into its sentence.
  await expect(why.locator("p").first()).toContainText(
    "Step step-sync was still running when the deployment ended; recovery intent 1 has since read the outcome back and found streambot ended in phase Succeeded, which does not say why it failed.",
  );
  await expect(why).toContainText(
    "but Delivery never accepted r4: r3 is still accepted in streambot/prod",
  );
  await expect(why).not.toContainText("Fix the cause");
  // A retry is how Delivery comes to accept it.
  await expect(
    main.getByRole("button", { name: "Retry as a new deployment" }),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("the environment names the desired image recovery applied, and its newest failure", async ({
  page,
}) => {
  await page.goto(`/environments/${RECOVERY_PROD}`);
  const main = page.getByRole("main");
  const header = main.locator("[data-page-header]");
  await expect(header).toContainText("Nothing in flight · ");
  await expect(
    header.getByRole("link", { name: "newest release r4 failed" }),
  ).toHaveAttribute("href", /^\/deployments\//u);
  const runtime = main.getByRole("region", { name: "Live runtime" });
  await expect(runtime).toContainText(
    "image:streambot runs desired r4's digest, which Delivery has not accepted",
  );
  await expect(runtime).toContainText("not accepted");
  await expect(runtime.locator(".status-failed")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test("a failure a newer acceptance superseded offers no retry, and says why", async ({
  page,
}) => {
  await page.goto(
    `/deployments/${await deploymentId(page, SUPERSEDED_REQUEST)}`,
  );
  const main = page.getByRole("main");
  await expect(
    main.locator("[data-page-header]").getByRole("status"),
  ).toHaveText(/failed · superseded by r3$/u);
  const why = main.getByRole("region", { name: "Why it failed" });
  await expect(why).toContainText("Superseded by r3");
  await expect(why).toContainText("Retry is off");
  await expect(why).not.toContainText("Fix the cause");
  await expect(
    main.getByRole("button", { name: "Retry as a new deployment" }),
  ).toHaveCount(0);
});

test("a failure with a newer request queued offers no retry, says why, and quotes the refusal", async ({
  page,
}) => {
  await page.goto(
    `/deployments/${await deploymentId(page, REFUSED_REQUEST, HELD_PROD)}`,
  );
  const main = page.getByRole("main");
  const why = main.getByRole("region", { name: "Why it failed" });
  // The recorded refusal is in the prose, not behind "inspect Workflow history".
  await expect(why).toContainText(`failed: ${REFUSAL}`);
  await expect(why).toContainText("A newer request, r2, is queued;");
  await expect(why).toContainText("Retry is off until it settles");
  await expect(why).not.toContainText("Fix the cause");
  await expect(
    why.getByRole("link", { name: "r2", exact: true }),
  ).toHaveAttribute("href", /^\/deployments\//u);
  await expect(
    main.getByRole("button", { name: "Retry as a new deployment" }),
  ).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

// Golink canary is tsmc's shape: two steps still running when the deployment
// ended, and a settled recovery that read two Applications back, one naming a
// phase and one naming none. A readback is never why a deployment failed.
const INTERRUPTED_CAUSE =
  "Step step-apply-safety was still running when the deployment ended";

test("every page leads a deployment that ended mid-step with that step, not with what recovery read back", async ({
  page,
}) => {
  await page.goto("/");
  const attention = page.getByRole("region", { name: "Needs attention" });
  const failing = attention
    .getByRole("listitem")
    .filter({ hasText: "Golink canary is failing repeatedly" });
  await expect(failing).toContainText(
    `The last 2 deployments failed, the newest with: ${INTERRUPTED_CAUSE}.`,
  );
  await expect(failing).not.toContainText("ended in phase");
  await expect(failing).not.toContainText("Recovery intent");

  await page.goto("/pipelines/golink");
  const canary = page.getByRole("region", { name: "canary", exact: true });
  await expect(canary).toContainText(INTERRUPTED_CAUSE);
  await expect(canary).not.toContainText("Recovery intent 1 read");

  await page.goto("/activity?action=deployment.failed");
  const row = page
    .getByRole("main")
    .locator("ol.activity > li")
    .filter({ hasText: "Golink canary" })
    .first();
  await expect(row).toContainText(INTERRUPTED_CAUSE);
  await expect(row).not.toContainText("ended in phase");
});

test("a failure recorded as a runtime error shows its sentence, and the raw text only in a collapsed disclosure", async ({
  page,
}) => {
  await page.goto(
    `/deployments/${await deploymentId(page, TRACED_REQUEST, INTERRUPTED)}`,
  );
  const main = page.getByRole("main");
  // The failure joins the parts as one sentence; the Evidence entry keeps
  // the recorded sentence boundaries. Neither has stray punctuation.
  const sentence =
    "Apply-safety refused golink at 2.0.0-1018413 before any sync; restored the source Argo last synced (history 44); Refusing golink sync because the read-only apply-safety preflight found: acid.zalan.do/postgresql golink/golink-postgresql changes /spec/volume/storageClass from zfs-ssd to zfs-ssd-lz4";
  const evidenceSentence =
    "Apply-safety refused golink at 2.0.0-1018413 before any sync; restored the source Argo last synced (history 44). Refusing golink sync because the read-only apply-safety preflight found: acid.zalan.do/postgresql golink/golink-postgresql changes /spec/volume/storageClass from zfs-ssd to zfs-ssd-lz4";
  const why = main.getByRole("region", { name: "Why it failed" });
  await expect(why).toContainText(`failed: ${sentence}`, {
    useInnerText: true,
  });
  // Nothing a person can see carries a source excerpt, a frame or a file path.
  for (const fragment of [
    "21895 |",
    "21896 |",
    "delivery-argocd.js",
    "assertApplySafe",
    "ManagedResourcesSchema",
  ])
    await expect(main).not.toContainText(fragment, { useInnerText: true });
  // The Evidence entry opens on the sentence too.
  const steps = main.getByRole("region", { name: "Steps" });
  await expect(steps).toContainText(evidenceSentence, {
    useInnerText: true,
  });
  for (const stray of [".;", "found;", "; -"])
    await expect(main).not.toContainText(stray, { useInnerText: true });
  // The raw text is in a disclosure that starts collapsed.
  const raw = main
    .locator("details.disclosure")
    .filter({ hasText: "Full error text" });
  await expect(raw.first()).not.toHaveAttribute("open", "");
  await expect(raw.first().locator("pre").first()).toBeHidden();
  await expect(raw.first().locator("pre").first()).toHaveText(
    APPLY_SAFETY_TRACE,
  );
  await raw.first().locator("summary").click();
  await expect(raw.first().locator("pre").first()).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("the deployment page folds the readback into the step's sentence and names what it covers", async ({
  page,
}) => {
  await page.goto(
    `/deployments/${await deploymentId(page, INTERRUPTED_REQUEST, INTERRUPTED)}`,
  );
  const main = page.getByRole("main");
  const why = main.getByRole("region", { name: "Why it failed" });
  // The first sentence is the step; recovery's finding follows in the same one.
  await expect(why.locator("p").first()).toContainText(
    `${INTERRUPTED_CAUSE}; recovery intent 1 has since read the outcome back and found ${READ_BACK_APPLICATION} ended in phase Succeeded, which does not say why it failed.`,
  );
  await expect(why).not.toContainText("Recovery intent 1 read");
  // A step the readback does not answer for says what it did read.
  const steps = main.getByRole("region", { name: "Steps" });
  await expect(steps).toContainText(
    `interrupted · recovery intent 1 read back ${READ_BACK_APPLICATION}, golink-canary, not this step`,
  );
  await expect(steps).not.toContainText("settled by recovery intent");
  await expectNoHorizontalOverflow(page);
});

test("Retry returns on an open failed deployment once the newer request is canceled", async ({
  page,
  baseURL,
}) => {
  if (baseURL === undefined) throw new Error("Playwright baseURL required");
  const headers = { Origin: baseURL };
  const failedId = await deploymentId(page, IDLE_FAILED_REQUEST, IDLE_FAILED);
  await page.goto(`/deployments/${failedId}`);
  const main = page.getByRole("main");
  const retry = main.getByRole("button", { name: "Retry as a new deployment" });
  await expect(retry).toBeVisible();
  // Another client requests a newer deployment while this page is open.
  const environment = await api(
    page,
    `/api/v1/environments/${encodeURIComponent(IDLE_FAILED)}`,
    EnvironmentDetailSchema,
  );
  const created = await page.request.post(
    `/api/v1/deployments/${failedId}/retry`,
    {
      headers,
      data: {
        requestId: crypto.randomUUID(),
        expectedGeneration: environment.environment.generation,
      },
    },
  );
  expect(created.status()).toBe(201);
  const newer = DeploymentSchema.parse(await created.json());
  const why = main.getByRole("region", { name: "Why it failed" });
  await expect(why).toContainText("Retry is off until it settles");
  await expect(retry).toHaveCount(0);
  // It settles; the older failure's page, still open, offers Retry again.
  const canceled = await page.request.post(
    `/api/v1/deployments/${newer.id}/cancel`,
    { headers },
  );
  expect(canceled.status()).toBe(200);
  await expect(why).not.toContainText("Retry is off until it settles");
  await expect(retry).toBeVisible();
  await expect(why).toContainText("Fix the cause");
  await expectNoHorizontalOverflow(page);
});

test("an environment that refuses requests says why beside the request button", async ({
  page,
}) => {
  // Arcade prod: an override deploy awaits approval, so requests are refused.
  await page.goto("/environments/arcade/prod");
  const form = page.getByRole("region", { name: "Request a release" });
  await expect(form).toContainText(
    "is awaiting approval. Requests are refused until it finishes or is canceled.",
  );
  await expect(form).not.toContainText(
    "This request will wait for a human approval",
  );
});

test("a promotion awaiting approval says how long it has waited, not that it is running", async ({
  page,
}) => {
  await page.goto("/pipelines/arcade");
  const prod = page.getByRole("region", { name: "prod", exact: true });
  await expect(prod.locator(".stage-standing")).toContainText(
    "r4 awaiting approval",
  );
  const action = prod.getByRole("listitem").filter({ hasText: "deploy r4" });
  await expect(action).toContainText(/awaiting approval for \d/u);
  await expect(action).not.toContainText("running");
});
