import { describe, expect, test } from "vitest";
import {
  isLedgerOnlyReceiver,
  shouldQueueWebhookEmail,
} from "#infrastructure/prisma-repository";

describe("webhook email delivery gating", () => {
  test("never queues truncation-only emails when no newly notified occurrences opened", () => {
    expect(
      shouldQueueWebhookEmail({
        emailEnabled: true,
        receiver: "alerts",
        newlyNotifiedCount: 0,
      }),
    ).toBe(false);
    expect(
      shouldQueueWebhookEmail({
        emailEnabled: true,
        receiver: "alerts",
        newlyNotifiedCount: 2,
      }),
    ).toBe(true);
    expect(
      shouldQueueWebhookEmail({
        emailEnabled: false,
        receiver: "alerts",
        newlyNotifiedCount: 2,
      }),
    ).toBe(false);
  });

  test("honors alerts-ledger-only receiver by suppressing incident emails", () => {
    expect(isLedgerOnlyReceiver("alerts-ledger-only")).toBe(true);
    expect(isLedgerOnlyReceiver("alerts")).toBe(false);
    expect(
      shouldQueueWebhookEmail({
        emailEnabled: true,
        receiver: "alerts-ledger-only",
        newlyNotifiedCount: 3,
      }),
    ).toBe(false);
  });
});
