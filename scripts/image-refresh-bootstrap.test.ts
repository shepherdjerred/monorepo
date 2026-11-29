import { generateKeyPairSync } from "node:crypto";
import { expect, test } from "vitest";
import { signImageRefreshAttestation } from "@shepherdjerred/delivery/image-refresh-attestation";
import { verifyFrozenIntent } from "../ci/ci-image/image-refresh-verifier.mjs";
import { imageRefreshAttestationFixture } from "../packages/delivery/src/testing/image-refresh-attestation-fixture.ts";

test("baked verifier accepts only the signed intent for this pod", () => {
  const keys = generateKeyPairSync("ed25519");
  const pem = keys.publicKey.export({ type: "spki", format: "pem" });
  const payload = imageRefreshAttestationFixture;
  const expected = { intentId: payload.intentId, podUid: payload.podUid };
  const signed = signImageRefreshAttestation(payload, keys.privateKey);
  expect(verifyFrozenIntent(signed, pem, expected)).toEqual({
    requestId: payload.intentId,
    sourceRevision: payload.sourceRevision,
    buildNumber: "1000100",
    catalogV2: false,
    originalArtifacts: [],
    targets: payload.targets,
  });
  expect(() =>
    verifyFrozenIntent(signed, pem, { ...expected, podUid: "other" }),
  ).toThrow();
  expect(() =>
    verifyFrozenIntent(
      { ...signed, payload: { ...payload, sourceRevision: "d".repeat(40) } },
      pem,
      expected,
    ),
  ).toThrow();
  expect(() =>
    verifyFrozenIntent(
      signed,
      generateKeyPairSync("ed25519").publicKey.export({
        type: "spki",
        format: "pem",
      }),
      expected,
    ),
  ).toThrow();
  expect(() => verifyFrozenIntent(signed, "not a key", expected)).toThrow();
  expect(() =>
    verifyFrozenIntent(
      signed,
      keys.privateKey.export({ type: "pkcs8", format: "pem" }),
      expected,
    ),
  ).toThrow(/public PEM/u);
});
