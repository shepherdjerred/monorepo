import { expect, test, vi } from "vitest";
import { createBskFeedback } from "./bsk-feedback.ts";

const origin = "https://support.better-skill-capped.example";
const requestId = "a9ab0531-9351-4299-b670-b46b478d7733";

function report(from = origin) {
  return new Request(`${origin}/`, {
    method: "POST",
    headers: { origin: from },
    body: new URLSearchParams({
      requestId,
      title: "Wrong lesson",
      lesson: "Wave control",
      body: "Next took me to the introduction.",
    }),
  });
}

test("anonymous feedback sends the same source event on retry and returns a receipt", async () => {
  const intake = vi.fn(async () => ({ id: "SUP-3", revision: 1 }));
  const app = createBskFeedback(origin, intake);
  for (const request of [report(), report()]) {
    const response = await app.fetch(request);
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain("Case SUP-3.");
  }
  expect(intake.mock.calls).toEqual([
    [
      expect.objectContaining({
        product: "bsk",
        requesterId: null,
        eventId: requestId,
        context: { lesson: "Wave control" },
      }),
    ],
    [
      expect.objectContaining({
        product: "bsk",
        requesterId: null,
        eventId: requestId,
        context: { lesson: "Wave control" },
      }),
    ],
  ]);
});

test("the public form checks origin and does not serve operator endpoints", async () => {
  const intake = vi.fn();
  const app = createBskFeedback(origin, intake);
  const crossOrigin = await app.fetch(report("https://example.org"));
  const operatorPath = await app.request("/trpc/list");
  expect(crossOrigin.status).toBe(403);
  expect(operatorPath.status).toBe(404);
  expect(intake).not.toHaveBeenCalled();
});
