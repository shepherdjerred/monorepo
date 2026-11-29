import { createPublicKey, verify } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const API = "https://delivery-attestation.delivery.svc.cluster.local:7354";
const PUBLIC_KEY = "/opt/image-refresh/attestation-public.pem";
const TOKEN = "/var/run/image-refresh-token/token";
const CA = "/var/run/image-refresh-ca/ca.crt";
const OUTPUT = "/verified/image-refresh.json";
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SHA = /^[a-f0-9]{40}$/u;
const DIGEST = /^docker\.io\/shepherdjerred\/ci-base@sha256:[a-f0-9]{64}$/u;

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** Verify the signed frozen input before executing anything from its checkout. */
export function verifyFrozenIntent(raw, pem, expected) {
  if (
    typeof pem !== "string" ||
    !/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----\n?$/u.test(
      pem,
    )
  )
    throw new Error("Image refresh verification key must be public PEM");
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== "ed25519")
    throw new Error("Image refresh public key is not Ed25519");
  if (
    raw === null ||
    typeof raw !== "object" ||
    typeof raw.signature !== "string" ||
    !/^[A-Za-z0-9_-]+$/u.test(raw.signature) ||
    raw.payload === null ||
    typeof raw.payload !== "object"
  )
    throw new Error("Malformed signed image refresh intent");
  if (
    !verify(
      null,
      Buffer.from(canonical(raw.payload)),
      key,
      Buffer.from(raw.signature, "base64url"),
    )
  )
    throw new Error("Invalid image refresh attestation signature");
  const input = raw.payload;
  if (
    input.version !== 1 ||
    !UUID.test(input.intentId) ||
    input.intentId !== expected.intentId ||
    input.podUid !== expected.podUid ||
    !SHA.test(input.sourceRevision) ||
    !DIGEST.test(input.runnerImage) ||
    !Number.isSafeInteger(input.sourcePipelineNumber) ||
    input.sourcePipelineNumber <= 0 ||
    typeof input.catalogV2 !== "boolean" ||
    !Array.isArray(input.originalArtifacts) ||
    !Array.isArray(input.targets) ||
    input.targets.length === 0 ||
    input.targets.some(
      (value, index) =>
        typeof value !== "string" ||
        !/^[a-z0-9][a-z0-9-]*$/u.test(value) ||
        (index > 0 && value <= input.targets[index - 1]),
    ) ||
    input.job === null ||
    typeof input.job !== "object" ||
    input.job.namespace !== "delivery-image-refresh-jobs" ||
    typeof input.job.name !== "string" ||
    typeof input.job.uid !== "string" ||
    !/^[a-f0-9]{64}$/u.test(input.job.specFingerprint)
  )
    throw new Error("Image refresh attestation identity or input mismatch");
  const buildNumber = input.sourcePipelineNumber + 1_000_000;
  if (!Number.isSafeInteger(buildNumber))
    throw new Error("Image refresh build number is out of range");
  return {
    requestId: input.intentId,
    sourceRevision: input.sourceRevision,
    buildNumber: String(buildNumber),
    catalogV2: input.catalogV2,
    originalArtifacts: input.originalArtifacts,
    targets: input.targets,
  };
}

export async function main() {
  const intentId = process.env.IMAGE_REFRESH_INTENT_ID;
  const podUid = process.env.POD_UID;
  if (
    typeof intentId !== "string" ||
    !UUID.test(intentId) ||
    typeof podUid !== "string" ||
    podUid.length === 0
  )
    throw new Error("Image refresh invocation identity is missing");
  if (process.env.NODE_EXTRA_CA_CERTS !== CA)
    throw new Error("Image refresh attestation CA is not configured");
  if ((await readFile(CA, "utf8")).trim().length === 0)
    throw new Error("Image refresh attestation CA is empty");
  const pem = await readFile(PUBLIC_KEY, "utf8");
  const token = (await readFile(TOKEN, "utf8")).trim();
  if (token.length === 0)
    throw new Error("Image refresh projected credential is missing");
  const response = await fetch(
    `${API}/api/v1/image-refresh/intents/${intentId}/authorized-job`,
    {
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok)
    throw new Error(
      `Image refresh authorization returned HTTP ${response.status}`,
    );
  const input = verifyFrozenIntent(await response.json(), pem, {
    intentId,
    podUid,
  });
  await writeFile(OUTPUT, JSON.stringify(input), { mode: 0o444, flag: "wx" });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
