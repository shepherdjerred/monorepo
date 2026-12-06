import {
  asCreationIntentPayload,
  asDareIntentPayload,
  readConfirmationIntentPayload,
} from "#src/lib/confirmation-intent/payload.ts";
import {
  ConfirmationIntentPayloadSchema,
  type ConfirmationIntentPayload,
} from "@scout-for-lol/data";
import { describe, expect, test } from "vitest";

const row = (kind: string, payload: string) => ({
  id: "3f1a0c8e-0000-4000-8000-000000000001",
  kind,
  payload,
});

describe("readConfirmationIntentPayload", () => {
  test("returns the parsed payload when both discriminators agree", () => {
    expect(
      readConfirmationIntentPayload(
        row("dare_accept", '{"kind":"dare_accept"}'),
      ),
    ).toEqual({ kind: "dare_accept" });
  });

  test("refuses a row whose column and payload disagree", () => {
    // The executed action comes from the payload while status responses report
    // the column, so silently preferring either one would run something the
    // user was never shown — on a Dare, changing a player’s consent.
    expect(() =>
      readConfirmationIntentPayload(
        row("dare_decline", '{"kind":"dare_publish"}'),
      ),
    ).toThrow(
      /stores kind "dare_decline" but its payload declares "dare_publish"/,
    );
  });

  test("refuses a payload that is not a known intent shape", () => {
    expect(() =>
      readConfirmationIntentPayload(row("dare_publish", '{"kind":"nonsense"}')),
    ).toThrow();
  });
});

describe("confirmation intent payload narrowing", () => {
  const darePayload: ConfirmationIntentPayload =
    ConfirmationIntentPayloadSchema.parse({ kind: "dare_accept" });
  const creationPayload: ConfirmationIntentPayload =
    ConfirmationIntentPayloadSchema.parse({
      kind: "report_update",
      guildId: "100000000000000001",
      reportId: 1,
      title: "Updated title",
    });
  const opsPayload: ConfirmationIntentPayload =
    ConfirmationIntentPayloadSchema.parse({
      kind: "ops_reconcile_pipeline",
      version: 1,
    });

  test("asCreationIntentPayload returns creation payloads and null for dare and ops payloads", () => {
    expect(asCreationIntentPayload(creationPayload)).toEqual(creationPayload);
    expect(asCreationIntentPayload(darePayload)).toBeNull();
    expect(asCreationIntentPayload(opsPayload)).toBeNull();
  });

  test("asDareIntentPayload returns dare payloads and null for creation and ops payloads", () => {
    expect(asDareIntentPayload(darePayload)).toEqual(darePayload);
    expect(asDareIntentPayload(creationPayload)).toBeNull();
    expect(asDareIntentPayload(opsPayload)).toBeNull();
  });
});
