import { expect, test } from "vitest";
import { observeAcceptedDelivery } from "#automation/notifications.ts";

const acquisitionFailed = {
  state: "accepted",
  event: { kind: "acquisition_failed" },
};

const lostAcquisition = () =>
  Promise.reject(
    new Error("Movie intervention lost its actual failed acquisition"),
  );
const reconcileThrows = () =>
  Promise.reject(new Error("observation continued past a proven receipt"));

test("an accepted acquisition_failed notice with provider proof does not re-run acknowledgement", async () => {
  await expect(
    observeAcceptedDelivery({
      snapshot: { ...acquisitionFailed, providerStatus: "delivered" },
      acknowledge: lostAcquisition,
      reconcile: reconcileThrows,
      assertActive() {
        // A proven receipt returns before the deadline check.
      },
    }),
  ).resolves.toEqual({ status: "accepted", reason: null });
  await expect(
    observeAcceptedDelivery({
      snapshot: { ...acquisitionFailed, providerStatus: "bounced" },
      acknowledge: lostAcquisition,
      reconcile: reconcileThrows,
      assertActive() {
        // A proven receipt returns before the deadline check.
      },
    }),
  ).resolves.toEqual({ status: "accepted", reason: null });
});

test("an accepted acquisition_failed notice still reconciles after the attempt leaves its command", async () => {
  let acknowledged = false;
  await expect(
    observeAcceptedDelivery({
      snapshot: { ...acquisitionFailed, providerStatus: null },
      acknowledge: () => {
        acknowledged = true;
        return Promise.reject(
          new Error("Movie intervention lost its actual failed acquisition"),
        );
      },
      reconcile: () => Promise.resolve({ status: "accepted", reason: null }),
      assertActive() {
        // Reconciliation still checks the activity deadline.
      },
    }),
  ).resolves.toEqual({ status: "accepted", reason: null });
  expect(acknowledged).toBe(true);
});

test("owner health with provider proof still reconciles", async () => {
  await expect(
    observeAcceptedDelivery({
      snapshot: {
        state: "accepted",
        providerStatus: "delivered",
        event: { kind: "owner_health" },
      },
      acknowledge: () => Promise.resolve(),
      reconcile: () =>
        Promise.reject(
          new Error("observation continued past a proven receipt"),
        ),
      assertActive() {
        // Owner health keeps the receipt read.
      },
    }),
  ).rejects.toThrow("observation continued past a proven receipt");
});

test("a sending notice still fails when acknowledgement rejects the source", async () => {
  await expect(
    observeAcceptedDelivery({
      snapshot: {
        state: "sending",
        providerStatus: null,
        event: { kind: "acquisition_failed" },
      },
      acknowledge: () =>
        Promise.reject(
          new Error("Movie intervention lost its actual failed acquisition"),
        ),
      reconcile: () => Promise.resolve({ status: "accepted", reason: null }),
      assertActive() {
        // The send has not been accepted, so the rejection still fails it.
      },
    }),
  ).rejects.toThrow("Movie intervention lost its actual failed acquisition");
});
