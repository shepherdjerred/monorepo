import { beforeAll, describe, expect, it } from "vitest";
import { createTestRuntime, type TestRuntime } from "#testing/runtime.ts";
import { assistantActor, assistantMayCall } from "./assistant-access.ts";

const TOKEN = "synthetic-assistant-token-for-tests-only";
let runtime: TestRuntime;
beforeAll(async () => {
  runtime = await createTestRuntime({ assistantToken: TOKEN });
});

async function status(path: string, authorization: string): Promise<number> {
  const response = await runtime.call("app", path, {
    login: null,
    headers: { authorization },
  });
  return response.status;
}

describe("Iris's limited token", () => {
  it("passes the login gate for the agent guide", async () => {
    expect(await status("/agent/SKILL.md", `Bearer ${TOKEN}`)).toBe(200);
  });

  it("refuses a wrong token, and every token when none is configured", async () => {
    expect(await status("/agent/SKILL.md", "Bearer wrong")).toBe(401);
    const unconfigured = await createTestRuntime();
    const response = await unconfigured.call("app", "/agent/SKILL.md", {
      login: null,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(response.status).toBe(401);
  });

  it("refuses the UI and everything that deletes or administers", async () => {
    for (const path of [
      "/",
      "/trpc/boards.delete",
      "/trpc/artifacts.delete",
      "/trpc/threads.deleteComment",
      "/trpc/maintenance.cleanup",
      "/trpc/boards.list,artifacts.delete",
      "/api/events/stream",
    ])
      expect(await status(path, `Bearer ${TOKEN}`), path).toBe(403);
  });

  it("covers reading, publishing and answering comments", () => {
    for (const [method, path] of [
      ["GET", "/trpc/boards.list"],
      ["GET", "/trpc/artifacts.get"],
      ["POST", "/trpc/threads.reply"],
      ["POST", "/api/uploads"],
      ["PUT", "/api/uploads/u1/blobs/abc"],
      ["POST", "/api/uploads/u1/commit"],
    ] as const)
      expect(assistantMayCall(method, path), path).toBe(true);
    expect(assistantMayCall("DELETE", "/api/uploads")).toBe(false);
  });

  it("acts as Iris whatever name the request gives", () => {
    expect(
      assistantActor({
        key: "agent:other",
        kind: "agent",
        name: "Other",
        metadata: {},
      }),
    ).toMatchObject({ key: "iris:jobs", kind: "agent", name: "Iris" });
  });
});
