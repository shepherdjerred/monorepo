import { z } from "zod/v4";
import { ManifestSchema } from "@shepherdjerred/better-skill-capped-manifest";
import { putS3Object } from "#shared/infra/s3.ts";

type S3UploadConfig = {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string | undefined;
  endpoint: string;
  bucket: string;
  key: string;
  region: string;
  forcePathStyle: boolean;
};

export type ManifestUploadResult = {
  bucket: string;
  key: string;
  sizeBytes: number;
  uploadedAt: string;
};

// Public Firestore REST document holding the current Skill Capped LoL manifest URL.
const FIRESTORE_MANIFEST_DOCUMENT_URL =
  "https://firestore.googleapis.com/v1/projects/sc-site-a8f24/databases/(default)/documents/content-location/lol-content-location";

const FirestoreDocumentSchema = z.object({
  fields: z.object({
    dumpUrl: z.object({
      stringValue: z.string(),
    }),
  }),
});

const FirestoreErrorSchema = z.object({
  error: z.object({
    code: z.number().optional(),
    status: z.string().optional(),
    message: z.string().optional(),
  }),
});

function loadS3Config(): S3UploadConfig | undefined {
  const bucket = Bun.env["S3_BUCKET_NAME"];
  if (bucket === undefined || bucket === "") {
    return undefined;
  }

  const accessKeyId = Bun.env["AWS_ACCESS_KEY_ID"];
  const secretAccessKey = Bun.env["AWS_SECRET_ACCESS_KEY"];
  const endpoint = Bun.env["S3_ENDPOINT"];

  if (
    accessKeyId === undefined ||
    accessKeyId === "" ||
    secretAccessKey === undefined ||
    secretAccessKey === "" ||
    endpoint === undefined ||
    endpoint === ""
  ) {
    throw new Error("Missing S3 credentials or endpoint for upload");
  }

  return {
    accessKeyId,
    secretAccessKey,
    sessionToken: Bun.env["AWS_SESSION_TOKEN"],
    endpoint,
    bucket,
    key: Bun.env["S3_KEY"] ?? "data/manifest.json",
    region: Bun.env["S3_REGION"] ?? "us-east-1",
    forcePathStyle: (Bun.env["S3_FORCE_PATH_STYLE"] ?? "true") === "true",
  };
}

async function formatFirestoreErrorDetail(response: Response): Promise<string> {
  const fallback = `${String(response.status)} ${response.statusText}`.trim();
  try {
    const parsedError = FirestoreErrorSchema.safeParse(await response.json());
    if (!parsedError.success) {
      return fallback;
    }
    const { status, message } = parsedError.data.error;
    const parts = [status, message].filter(
      (part) => part !== undefined && part !== "",
    );
    return parts.length > 0
      ? `${String(response.status)} (${parts.join(": ")})`
      : fallback;
  } catch {
    return fallback;
  }
}

export type FetcherActivities = typeof fetcherActivities;

export const fetcherActivities = {
  async getFirestoreManifestUrl(): Promise<string> {
    const response = await fetch(FIRESTORE_MANIFEST_DOCUMENT_URL, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      const detail = await formatFirestoreErrorDetail(response);
      throw new Error(`Failed to fetch Firestore manifest document: ${detail}`);
    }
    const payload: unknown = await response.json();
    const document = FirestoreDocumentSchema.parse(payload);
    const dumpUrl = document.fields.dumpUrl.stringValue;
    console.warn(`Found manifest URL: ${dumpUrl}`);
    return dumpUrl;
  },

  // Fetches the manifest and uploads it to S3 in a single activity so the
  // multi-MB JSON body never crosses the activity↔worker boundary (Temporal
  // caps activity result payloads at 2 MiB).
  async fetchAndUploadManifest(url: string): Promise<ManifestUploadResult> {
    const config = loadS3Config();
    if (config === undefined) {
      throw new Error(
        "S3_BUCKET_NAME is not set; refusing to fetch manifest without an upload destination",
      );
    }

    const response = await fetch(url, {
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      throw new Error(
        `Failed to fetch manifest: ${String(response.status)} ${response.statusText}`,
      );
    }
    const json: unknown = await response.json();
    // Keep the last published catalog when upstream changes beyond what the
    // site can render. This uses the same contract as the browser fetch.
    ManifestSchema.parse(json);
    const body = JSON.stringify(json);
    const sizeBytes = Buffer.byteLength(body, "utf8");

    await putS3Object({ ...config, contentType: "application/json" }, body);

    const uploadedAt = new Date().toISOString();
    console.warn(
      `Manifest uploaded to s3://${config.bucket}/${config.key} (${String(sizeBytes)} bytes)`,
    );
    return { bucket: config.bucket, key: config.key, sizeBytes, uploadedAt };
  },
};
