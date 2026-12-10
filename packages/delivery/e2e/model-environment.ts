import type { Page } from "@playwright/test";
import { z } from "zod";
import { CreateDeploymentV2Schema } from "#shared/deployment-request-contract.ts";
import { EnvironmentPageDetailSchema } from "#shared/hub/hub-contract.ts";
import { EnvironmentSelectionSchema } from "#shared/model/contract.ts";
import { routeProcedure, type Answer } from "./trpc.ts";

const TERMINAL = new Set(["succeeded", "failed", "canceled"]);

const ById = z.object({ id: z.string() });

/**
 * Show an environment page as if nothing were queued, running or awaiting
 * approval there, so a spec can exercise the requests an idle environment
 * offers. The harness keeps a waiting override in Arcade production for the
 * approval specs, and the page rightly refuses every request while it waits.
 * Only the page's read is changed; the server's state stays as seeded. The
 * returned function shows the server's state again.
 */
export async function showIdle(page: Page, environmentId: string) {
  return routeProcedure(page, "environment.detail", (input) =>
    ById.parse(input).id === environmentId
      ? {
          real: true,
          transform: (served) => {
            const detail = EnvironmentPageDetailSchema.parse(served);
            return {
              ...detail,
              environment: { ...detail.environment, activeDeploymentId: null },
              deployments: detail.deployments.filter((deployment) =>
                TERMINAL.has(deployment.status),
              ),
            };
          },
        }
      : { real: true },
  );
}

/**
 * Show an environment whose accepted selection already uses its declared
 * recipe and configuration, so nothing is left for a rebind or a promotion
 * of the accepted set revision to change. Only the page's read is changed.
 */
export async function showDeclaredBindingAccepted(
  page: Page,
  environmentId: string,
) {
  await routeProcedure(page, "environment.selection", (input) =>
    ById.parse(input).id === environmentId
      ? {
          real: true,
          transform: (served) => {
            const view = EnvironmentSelectionSchema.parse(served);
            if (view.accepted === null)
              throw new Error(`${environmentId} has accepted a selection`);
            return {
              ...view,
              declared: {
                ...view.declared,
                recipeRevisionId: view.accepted.recipeRevisionId,
                configurationRevisionId: view.accepted.configurationRevisionId,
              },
            };
          },
        }
      : { real: true },
  );
}

/** Answer the next deployment request with the server's refusal, as the API words it. */
export async function refuseDeploymentRequest(
  page: Page,
  status: number,
  error: { code: string; message: string },
) {
  let answered = false;
  await routeProcedure(page, "deployment.request", () => {
    if (answered) return { real: true };
    answered = true;
    return { error: { status, ...error } };
  });
}

/**
 * Capture the next deployment request without sending it, so every spec
 * reads the same seeded record; the server's admission of each kind is
 * covered by its integration tests. The route is in place before the caller
 * acts; the returned function waits for the request. With `held`, the
 * request stays in flight until that promise settles, then fails.
 */
export async function captureDeploymentRequest(
  page: Page,
  held?: Promise<unknown>,
) {
  const { promise, resolve } = Promise.withResolvers<unknown>();
  await routeProcedure(
    page,
    "deployment.request",
    async (input): Promise<Answer> => {
      resolve(input);
      await held;
      return "abort";
    },
  );
  return async () => CreateDeploymentV2Schema.parse(await promise);
}
