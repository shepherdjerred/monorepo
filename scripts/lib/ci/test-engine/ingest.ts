import type { IngestRunPayload } from "../../../../packages/test-engine/src/shared/ingest-schema.ts";
import type { TestEngineFetch } from "../test-engine-s3.ts";
import {
  discardBody,
  ingestResponseFailure,
  logTestEngineFailure,
  receiveResponse,
} from "./failure.ts";

const INGEST_TIMEOUT_MS = 60_000;

/** POST a run to Test Engine. Logs a failure and answers false; never throws. */
export async function postIngestPayload(
  ingestUrl: string,
  token: string | undefined,
  payload: IngestRunPayload,
  fetchImpl: TestEngineFetch,
): Promise<boolean> {
  try {
    const endpoint = `${ingestUrl.replace(/\/+$/u, "")}/api/ingest/run`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
    };
    const response = await receiveResponse(
      fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(INGEST_TIMEOUT_MS),
      }),
    );
    await discardBody(response);
    if (!response.ok) throw ingestResponseFailure(response.status);
    return true;
  } catch (error) {
    logTestEngineFailure("ingest POST to /api/ingest/run", error);
    return false;
  }
}
