import { generateKeyPairSync } from "node:crypto";
import { expect, test } from "vitest";
import { imageRefreshAttestationFixture as payload } from "#testing/image-refresh-attestation-fixture.ts";
import {
  signImageRefreshAttestation,
  verifyImageRefreshAttestation,
} from "./image-refresh-attestation.ts";

const keys = generateKeyPairSync("ed25519");
const expected = { intentId: payload.intentId, podUid: payload.podUid };

test("attestation verifies frozen input and invocation", () => {
  const signed = signImageRefreshAttestation(payload, keys.privateKey);
  expect(
    verifyImageRefreshAttestation(signed, keys.publicKey, expected),
  ).toEqual(payload);
  expect(() =>
    verifyImageRefreshAttestation(signed, keys.publicKey, {
      ...expected,
      podUid: "other",
    }),
  ).toThrow();
  expect(() =>
    verifyImageRefreshAttestation(
      { ...signed, payload: { ...payload, sourceRevision: "d".repeat(40) } },
      keys.publicKey,
      expected,
    ),
  ).toThrow();
  expect(() =>
    verifyImageRefreshAttestation(
      signed,
      generateKeyPairSync("ed25519").publicKey,
      expected,
    ),
  ).toThrow();
});

test("refuses duplicate or unordered targets and other signature algorithms", () => {
  expect(() =>
    signImageRefreshAttestation(
      { ...payload, targets: ["tracker", "delivery"] },
      keys.privateKey,
    ),
  ).toThrow();
  expect(() =>
    signImageRefreshAttestation(
      { ...payload, targets: ["delivery", "delivery"] },
      keys.privateKey,
    ),
  ).toThrow();
  expect(() =>
    signImageRefreshAttestation(
      payload,
      generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey,
    ),
  ).toThrow();
});
