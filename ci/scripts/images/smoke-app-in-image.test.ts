import { expect, test } from "vitest";
import { IngestBatchSchema } from "../../../packages/storm-stats/src/shared/ingest-events.ts";
import { SMOKE_INGEST_BATCH } from "../../../packages/storm-stats/src/smoke.ts";
import { APPLICATION_IMAGE_TARGETS } from "./image-targets.ts";
import { imageSmokeCommand } from "./smoke-app-in-image.ts";

test("parallel image smoke targets have distinct fixed listener ports", () => {
  const listeners = new Map<string, string>();
  for (const target of APPLICATION_IMAGE_TARGETS) {
    for (const [key, port] of Object.entries(imageSmokeCommand(target).env)) {
      if (port === "0" || !/(?:^|_)PORT$/u.test(key)) continue;
      const name = `${target}.${key}`;
      expect(listeners.get(port), `${name} also binds ${port}`).toBeUndefined();
      listeners.set(port, name);
    }
  }
});

test("alert-dashboard in-image smoke runs the compiled AOT binary", () => {
  expect(imageSmokeCommand("alert-dashboard")).toEqual({
    command: "/usr/local/bin/alert-dashboard --smoke",
    env: {},
  });
});

test("test-engine in-image smoke runs the compiled AOT binary", () => {
  expect(imageSmokeCommand("test-engine")).toEqual({
    command: "/usr/local/bin/test-engine --smoke",
    env: {},
  });
});

test("analytics in-image smoke runs the compiled AOT binary", () => {
  expect(imageSmokeCommand("analytics")).toEqual({
    command: "/usr/local/bin/analytics --smoke",
    env: {},
  });
});

test("agents in-image smoke runs the compiled AOT binary", () => {
  expect(imageSmokeCommand("agents")).toEqual({
    command: "hc --version && /usr/local/bin/agents --smoke",
    env: {},
  });
});

test("finance in-image smoke runs the compiled AOT binary", () => {
  expect(imageSmokeCommand("finance")).toEqual({
    command: "/usr/local/bin/finance --smoke",
    env: {},
  });
});

test("mailbox in-image smoke runs the compiled AOT binary", () => {
  expect(imageSmokeCommand("mailbox")).toEqual({
    command: "/usr/local/bin/mailbox --smoke",
    env: {},
  });
});

test("storm-stats in-image smoke ingest payload satisfies IngestBatchSchema", () => {
  const parsed = IngestBatchSchema.parse(SMOKE_INGEST_BATCH);
  expect(parsed.schemaVersion).toBe(3);
  expect(parsed.domainSnapshots).toBeNull();
  expect(parsed.serverSnapshot).toBeNull();
  expect(parsed.events).toHaveLength(1);
});
