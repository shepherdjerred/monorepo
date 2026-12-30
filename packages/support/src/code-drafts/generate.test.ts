import { expect, test, vi } from "vitest";
import { draftFromSources } from "./generate.ts";

test("sends the question and source excerpts and records the pinned source citation", async () => {
  const question = "Can Scout disable automatic match notifications?";
  const excerpt = {
    path: "packages/scout-for-lol/notifications.ts",
    line: 4,
    excerpt: "export const notificationPreferences = true;",
  };
  const evidence = { revision: "a".repeat(40), excerpts: [excerpt] };
  const complete = vi.fn(async () => ({
    body: "You can change match notifications in account settings.",
    sources: [{ index: 0, summary: "Notification preferences are supported." }],
  }));
  const proposal = await draftFromSources(evidence, question, complete);
  expect(complete).toHaveBeenCalledWith(
    JSON.stringify({ question, excerpts: [{ index: 0, ...excerpt }] }),
  );
  expect(proposal).toMatchObject({
    evidence: [{ path: excerpt.path, revision: evidence.revision }],
  });
});
