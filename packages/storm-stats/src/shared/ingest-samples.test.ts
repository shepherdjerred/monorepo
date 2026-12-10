import path from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import { IngestBatchSchema } from "./ingest-events.ts";

// The Storm's IngestContractTest serializes these batches from its Java wire
// records. Parsing them here catches a type or nullability drift between the
// exporter and this schema before it stalls live ingest.
const samplesPath = path.join(
  import.meta.dirname,
  "../../contracts/ingest-samples.json",
);

test("every exporter sample batch satisfies the ingest schema", async () => {
  const samples = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(await Bun.file(samplesPath).text()));
  expect(Object.keys(samples).toSorted()).toEqual(["populated", "sparse"]);
  for (const [name, batch] of Object.entries(samples)) {
    const parsed = IngestBatchSchema.safeParse(batch);
    expect(
      parsed.success ? [] : parsed.error.issues,
      `sample "${name}"`,
    ).toEqual([]);
  }
});
