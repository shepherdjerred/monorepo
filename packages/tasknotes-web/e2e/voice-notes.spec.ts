import { expect, test, type Page } from "@playwright/test";
import { Priority, VoiceNoteStatus } from "@shepherdjerred/facet-protocol";
import { z } from "zod";
import { accessHeaders, accessToken } from "./fixture-access.ts";

function tinyWavBuffer(): Buffer {
  const sampleRate = 8000;
  const numSamples = 800;
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

async function signIn(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.getByLabel("Access token").fill(accessToken);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("main")).not.toContainText("Sign in to Facet");
}

test("uploads, streams, edits, archives, and deletes a voice note via the server", async ({
  page,
  request,
}) => {
  const suffix = crypto.randomUUID().slice(0, 6);
  const editedTitle = `Field memo ${suffix}`;

  await signIn(page, "/voice-notes");
  await expect(
    page.getByRole("heading", { name: "Voice Notes", exact: true }),
  ).toBeVisible();

  await page.getByLabel("Upload audio file").setInputFiles({
    name: `memo-${suffix}.wav`,
    mimeType: "audio/wav",
    buffer: tinyWavBuffer(),
  });

  await expect(page).toHaveURL(/\/voice-notes\?note=/u);
  const noteId = new URL(page.url()).searchParams.get("note");
  expect(noteId).toMatch(/^[0-9a-f-]{36}$/iu);

  // Audio endpoint stays private without a bearer token.
  const denied = await request.get(`/api/v1/voice-notes/${noteId ?? ""}/audio`);
  expect(denied.status()).toBe(401);

  const audio = page.locator("audio.voice-note-audio");
  await expect(audio).toBeVisible();
  await expect(audio).toHaveAttribute("src", /^blob:/u);

  // Edit title and verify persistence on server and after reload.
  const titleInput = page.getByRole("textbox", { name: "Voice note title" });
  await titleInput.fill(editedTitle);
  await titleInput.press("Enter");
  await expect
    .poll(async () => {
      const response = await request.get(
        `/api/v1/voice-notes/${noteId ?? ""}`,
        {
          headers: accessHeaders,
        },
      );
      return z.object({ title: z.string() }).parse(await response.json()).title;
    })
    .toBe(editedTitle);

  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "Voice note title" }),
  ).toHaveValue(editedTitle);

  // Archive and unarchive.
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Unarchive", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Unarchive", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Archive", exact: true }),
  ).toBeVisible();

  // Delete with confirmation.
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page
    .getByRole("button", { name: "Confirm delete", exact: true })
    .click();
  await expect(page).toHaveURL(/\/voice-notes$/u);
  await expect(page.getByText("Voice note deleted.")).toBeVisible();
});

test.describe("voice notes review flow", () => {
  test.use({ serviceWorkers: "block" });

  test("reviews suggested tasks, toggles transcript versions, and navigates to promoted tasks", async ({
    page,
  }) => {
    const noteId = `vn-e2e-${crypto.randomUUID().slice(0, 6)}`;
    const promotedTaskId = `task-e2e-${crypto.randomUUID().slice(0, 6)}`;
    const now = "2026-11-25T16:30:00.000Z";

    let noteState = {
      id: noteId,
      user_id: "admin",
      title: "Sprint planning capture",
      summary: "Finalize release notes and schedule demo.",
      transcript: "Finalize release notes and schedule the Friday demo.",
      raw_transcript: "uh finalize release notes and like schedule friday demo",
      status: VoiceNoteStatus.Ready,
      duration_seconds: 74,
      audio_mime_type: "audio/wav",
      audio_byte_size: 1644,
      source_device: "iPhone",
      tags: ["release", "demo"],
      suggested_tasks: [
        {
          id: "st-promote",
          title: "Finalize release notes",
          description: "Include voice notes changelog",
          suggested_project_name: "Inbox",
          suggested_due_date: "2026-11-28",
          suggested_priority: Priority.P2,
          dismissed: false,
        },
        {
          id: "st-dismiss",
          title: "Order extra cables",
          description: "",
          dismissed: false,
        },
      ],
      recorded_at: now,
      processed_at: now,
      is_archived: false,
      is_deleted: false,
      created_at: now,
      updated_at: now,
    };

    let createdTask: {
      id: string;
      user_id: string;
      project_id: string;
      title: string;
      description: string;
      priority: Priority;
      child_order: number;
      is_recurring: boolean;
      label_ids: string[];
      completed: boolean;
      is_deleted: boolean;
      created_at: string;
      updated_at: string;
    } | null = null;

    await page.route("**/api/v1/sync", async (route) => {
      const response = await route.fetch();
      const payload = z
        .looseObject({
          tasks: z.array(z.looseObject({ id: z.string() })),
          projects: z.array(
            z.looseObject({ id: z.string(), is_inbox: z.boolean() }),
          ),
          voice_notes: z.array(z.unknown()).optional(),
        })
        .parse(await response.json());
      const inboxId =
        payload.projects.find((project) => project.is_inbox)?.id ?? "";
      if (createdTask?.project_id === "") {
        createdTask = { ...createdTask, project_id: inboxId };
      }
      const mergedTasks =
        createdTask === null ? payload.tasks : [...payload.tasks, createdTask];
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ...payload,
          tasks: mergedTasks,
          voice_notes: [noteState],
        }),
      });
    });

    await page.route(`**/api/v1/voice-notes/${noteId}/audio`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "audio/wav",
        body: tinyWavBuffer(),
      });
    });

    await page.route(
      `**/api/v1/voice-notes/${noteId}/suggested-tasks/st-promote/promote`,
      async (route) => {
        createdTask = {
          id: promotedTaskId,
          user_id: "admin",
          project_id: "",
          title: "Finalize release notes",
          description: "Include voice notes changelog",
          priority: Priority.P2,
          child_order: 0,
          is_recurring: false,
          label_ids: [],
          completed: false,
          is_deleted: false,
          created_at: now,
          updated_at: now,
        };
        noteState = {
          ...noteState,
          suggested_tasks: noteState.suggested_tasks.map((item) =>
            item.id === "st-promote"
              ? { ...item, created_task_id: promotedTaskId }
              : item,
          ),
        };
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ task: createdTask, voice_note: noteState }),
        });
      },
    );

    await page.route(
      `**/api/v1/voice-notes/${noteId}/suggested-tasks/st-dismiss/dismiss`,
      async (route) => {
        noteState = {
          ...noteState,
          suggested_tasks: noteState.suggested_tasks.map((item) =>
            item.id === "st-dismiss" ? { ...item, dismissed: true } : item,
          ),
        };
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(noteState),
        });
      },
    );

    await signIn(page, `/voice-notes?note=${noteId}`);

    // Audio player loads from authenticated blob.
    await expect(page.locator("audio.voice-note-audio")).toHaveAttribute(
      "src",
      /^blob:/u,
    );

    // Toggle Cleaned / Raw transcript.
    await expect(
      page.getByText("Finalize release notes and schedule the Friday demo."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Raw", exact: true }).click();
    await expect(
      page.getByText("uh finalize release notes and like schedule friday demo"),
    ).toBeVisible();
    await page.getByRole("button", { name: "Cleaned", exact: true }).click();

    // Dismiss second suggestion.
    await page
      .getByRole("button", { name: "Dismiss", exact: true })
      .last()
      .click();
    await expect(page.getByText("Dismissed", { exact: true })).toBeVisible();

    // Promote first suggestion and follow "Added" link to task details.
    await page
      .getByRole("button", { name: "Add to Facet", exact: true })
      .click();
    const addedLink = page.getByRole("link", { name: "Added", exact: true });
    await expect(addedLink).toBeVisible();
    await addedLink.click();

    await expect(
      page.getByRole("region", { name: "Task details" }),
    ).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Task name" })).toHaveValue(
      "Finalize release notes",
    );
  });
});
