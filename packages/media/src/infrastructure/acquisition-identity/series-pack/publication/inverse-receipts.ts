import type { Operation } from "#generated/prisma/client.ts";
import { SeriesPackPublicationInversePayloadV1Schema } from "#shared/acquisition/series-pack-publication-v1.ts";
import { readSeriesPackBatchCommandReceiptV1 } from "./receipts.ts";

export function seriesPackInverseKeyV1(attemptId: string, batchIndex: number) {
  return `series-pack-publication-inverse-v1:${attemptId}:${String(batchIndex)}`;
}
export function readSeriesPackInverseV1(row: Operation) {
  return readSeriesPackBatchCommandReceiptV1(
    row,
    (raw) => SeriesPackPublicationInversePayloadV1Schema.parse(raw),
    seriesPackInverseKeyV1,
    "Series pack inverse lost its literal actual completion parent",
  );
}
