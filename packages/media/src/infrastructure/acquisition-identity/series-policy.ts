import type { Prisma } from "#generated/prisma/client.ts";
import type { LibrarySeriesManagementV2Schema } from "#shared/acquisition/library-management.ts";
import type { z } from "zod";
import type { LibraryManagementInvocation } from "./library-policy.ts";

type SeriesManagement = z.infer<typeof LibrarySeriesManagementV2Schema>;

/** Library handoff receipts have been removed; no handoff series policy exists. */
export function readLibrarySeriesPolicy(
  _tx: Prisma.TransactionClient,
  _input: { seriesId: string; epoch: number; expected?: SeriesManagement },
  _invocation: LibraryManagementInvocation,
): Promise<{
  approvedProfileId: string;
  proof: Omit<SeriesManagement, "monitoringMask"> & {
    monitoringMask?: NonNullable<SeriesManagement["monitoringMask"]>;
  };
} | null> {
  return Promise.resolve(null);
}
