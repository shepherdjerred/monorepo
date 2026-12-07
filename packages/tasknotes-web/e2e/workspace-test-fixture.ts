import { expect, type APIRequestContext, type Page } from "@playwright/test";
import type {
  QueuedCommand,
  SyncCommand,
} from "@shepherdjerred/facet-protocol";
import { z } from "zod";
import { accessHeaders, accessToken } from "./fixture-access.ts";

const ResponseSchema = z.object({
  temp_id_mapping: z.record(z.string(), z.string()),
  tasks: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      section_id: z.string().optional(),
      due_date: z.string().optional(),
      comments: z
        .array(z.object({ id: z.string(), file_name: z.string().optional() }))
        .optional(),
    }),
  ),
});

export async function syncResponseFor(
  request: APIRequestContext,
  commands: QueuedCommand[],
) {
  const response = await request.post("/api/v1/sync", {
    headers: accessHeaders,
    data: { commands },
  });
  await expect(response).toBeOK();
  return ResponseSchema.parse(await response.json());
}

export async function submitCommand(
  request: APIRequestContext,
  command: SyncCommand,
): Promise<string> {
  const tempId = crypto.randomUUID();
  const response = await syncResponseFor(request, [
    { temp_id: tempId, uuid: crypto.randomUUID(), command },
  ]);
  const id = response.temp_id_mapping[tempId];
  if (id === undefined)
    throw new Error("The test server did not return the created entity.");
  return id;
}

export async function signInWorkspace(
  page: Page,
  path: string,
  remember = false,
): Promise<void> {
  await page.goto(path);
  await page.getByLabel("Access token").fill(accessToken);
  if (remember) await page.getByLabel("Remember on this browser").check();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("main")).not.toContainText("Sign in to Facet");
}
