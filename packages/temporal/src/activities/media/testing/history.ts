import assert from "node:assert/strict";
import { z } from "zod";

const PayloadCandidate = z.object({
  metadata: z.object({ encoding: z.unknown() }),
});
const Payload = z.object({
  metadata: z.object({ encoding: z.string() }),
  data: z.string().optional(),
});

/** Inspect actual payload bytes; searching protobuf JSON alone cannot detect encoded private inputs. */
export function assertPrivateHistory(
  history: string,
  privateValues: readonly string[],
) {
  const decoded: string[] = [];
  collectPayloads(JSON.parse(history), decoded);
  assert.ok(decoded.length > 0, "History must contain actual JSON payloads");
  for (const payload of decoded)
    for (const value of privateValues)
      assert.ok(
        !payload.includes(value),
        "Workflow payload contains private input",
      );
}

function collectPayloads(value: unknown, decoded: string[]): void {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const child of value) collectPayloads(child, decoded);
    return;
  }
  if (PayloadCandidate.safeParse(value).success) {
    const payload = Payload.parse(value);
    const encoding = Buffer.from(payload.metadata.encoding, "base64").toString(
      "utf8",
    );
    assert.ok(
      encoding === "json/plain" || encoding === "binary/null",
      "History contains an unexpected binary payload",
    );
    if (encoding === "json/plain") {
      assert.ok(
        payload.data !== undefined,
        "JSON history payload bytes are missing",
      );
      decoded.push(
        JSON.stringify(
          JSON.parse(Buffer.from(payload.data, "base64").toString("utf8")),
        ),
      );
    }
  }
  for (const child of Object.values(value)) collectPayloads(child, decoded);
}
