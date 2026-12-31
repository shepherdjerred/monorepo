import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { constantTimeEqual } from "@shepherdjerred/console-server";
import { describe, expect, test } from "vitest";
import { authenticateBearerClient, isSenderDomainAllowed } from "./auth.ts";
import { loadMailConfig } from "./config.ts";
import { parseInboundMime, synthesizeMimeMessage } from "./mime.ts";
import { MailStore } from "./store.ts";
import {
  buildSampleEnqueueInput,
  registerMailRepositoryContractSuite,
  type HarnessCreator,
} from "./store-contract.ts";
import { registerMailPagingContractSuite } from "./store-paging-contract.ts";

const createHarness: HarnessCreator = async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mail-sqlite-contract-"));
  const dbPath = path.join(dir, "mail.sqlite");
  return {
    factory: {
      open: async (options) => MailStore.open(dbPath, options),
      reopenSameBacking: async (options) => MailStore.open(dbPath, options),
    },
    cleanup: async () => {
      await rm(dir, { recursive: true, force: true });
    },
  };
};

registerMailRepositoryContractSuite("MailStore (SQLite)", createHarness);
registerMailPagingContractSuite("MailStore (SQLite)", createHarness);

describe("MIME synthesis and auth/domain helpers", () => {
  test("synthesizes canonical MIME and verifies auth/domain helpers", async () => {
    const synthesized = await synthesizeMimeMessage({
      to: ["Ops Team <ops@sjer.red>"],
      from: "Hub Alerts <alerts@sjer.red>",
      subject: "Synthetic check",
      plainBody: "Plain hello",
      htmlBody: "<p>HTML hello</p>",
      messageId: "custom-123@sjer.red",
      tag: "probe",
    });
    expect(synthesized.rfcMessageId).toBe("<custom-123@sjer.red>");
    expect(synthesized.mailFrom).toBe("alerts@sjer.red");
    expect(synthesized.recipients).toEqual(["ops@sjer.red"]);

    const parsedBack = await parseInboundMime(synthesized.rawMime);
    expect(parsedBack.fromAddress).toBe("alerts@sjer.red");
    expect(parsedBack.subject).toBe("Synthetic check");
    expect(parsedBack.plainBody?.trim()).toBe("Plain hello");
    expect(parsedBack.htmlBody?.trim()).toBe("<p>HTML hello</p>");
    expect(parsedBack.rfcMessageId).toBe("<custom-123@sjer.red>");

    expect(constantTimeEqual("secret-abc", "secret-abc")).toBe(true);
    expect(constantTimeEqual("secret-abc", "secret-xyz")).toBe(false);
    expect(constantTimeEqual("short", "much-longer-secret")).toBe(false);

    expect(
      isSenderDomainAllowed("Hub Alerts <alerts@SJER.RED>", {
        allowedFromDomains: ["sjer.red"],
      }),
    ).toBe(true);
    expect(
      isSenderDomainAllowed("alerts@other.example", {
        allowedFromDomains: ["*"],
      }),
    ).toBe(true);
    expect(
      isSenderDomainAllowed("alerts@other.example", {
        allowedFromDomains: ["sjer.red"],
      }),
    ).toBe(false);

    const cfg = loadMailConfig({});
    expect(cfg.port).toBe(7370);
    expect(cfg.clients).toEqual({});
    expect(authenticateBearerClient("Bearer nope", cfg.clients)).toBeNull();
  });

  test("cancelMessage transitions queued/retrying to failed and rejects other states", () => {
    const store = MailStore.open(":memory:");
    try {
      const queued = store.enqueueMessage(buildSampleEnqueueInput());
      const cancelled = store.cancelMessage(queued.message.id, {
        nowIso: "2026-11-24T12:08:00.000Z",
        reason: "Duplicate notification",
      });
      expect(cancelled.kind).toBe("ok");
      if (cancelled.kind === "ok") {
        expect(cancelled.message.status).toBe("failed");
        expect(cancelled.message.failedAt).toBe("2026-11-24T12:08:00.000Z");
        expect(cancelled.message.lastError).toBe(
          "Cancelled by operator: Duplicate notification",
        );
      }

      expect(store.cancelMessage(queued.message.id)).toEqual({
        kind: "invalid_status",
        status: "failed",
      });
      expect(store.cancelMessage("does-not-exist")).toEqual({
        kind: "not_found",
      });
    } finally {
      store.close();
    }
  });
});
