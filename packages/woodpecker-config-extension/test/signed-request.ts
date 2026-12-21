import { createHash, generateKeyPairSync, type KeyObject } from "node:crypto";
import { createSigner, httpbis } from "http-message-signatures";
import { z } from "zod";
import fixture from "./fixtures/woodpecker-v3.18.1-config-request.json" with { type: "json" };
import { TEST_IMAGES } from "./identity.ts";

export const TEST_CATALOG_JSON = JSON.stringify({
  entries: Object.entries(TEST_IMAGES.catalog).map(([name, reference]) => ({
    name,
    value: reference.slice(name.length + 1),
  })),
});

export const ConfigResponseSchema = z.object({
  configs: z.array(z.object({ name: z.string(), data: z.string() })),
});

export function createTestSigningKeyPair(): {
  readonly publicKey: KeyObject;
  readonly privateKey: KeyObject;
} {
  return generateKeyPairSync("ed25519");
}

export async function createSignedConfigRequest(
  privateKey: KeyObject,
  pipelineOverrides: Record<string, unknown>,
  repoId = fixture.repo.id,
): Promise<Request> {
  const body = JSON.stringify({
    ...fixture,
    repo: { ...fixture.repo, id: repoId },
    pipeline: {
      ...fixture.pipeline,
      ...pipelineOverrides,
    },
  });
  const signed = await httpbis.signMessage(
    {
      key: createSigner(privateKey, "ed25519", "test-key"),
      fields: ["@request-target", "content-digest"],
    },
    {
      method: "POST",
      url: "http://localhost/ciconfig",
      headers: {
        "content-type": "application/json",
        "content-digest": `sha-256=:${createHash("sha256").update(body).digest("base64")}:`,
      },
    },
  );
  return new Request(signed.url, {
    method: signed.method,
    headers: Object.fromEntries(
      Object.entries(signed.headers).map(([name, value]) => [
        name,
        Array.isArray(value) ? value.join(", ") : value,
      ]),
    ),
    body,
  });
}
