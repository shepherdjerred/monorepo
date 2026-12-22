import type { Prisma } from "#generated/prisma/client.ts";
import type { LibrarySeriesManagement } from "#shared/acquisition/library-management.ts";
import type { PlexAccess } from "#shared/plex-events/contract.ts";
import {
  protectLibraryManagement,
  type LibraryManagementInvocation,
  type LibraryManagementResult,
} from "./library-policy.ts";

type Input = {
  mediaIds: readonly string[];
  epoch: number;
  access: PlexAccess;
  expected?: LibrarySeriesManagement;
  receiptId?: string;
};

/** Library handoff receipts have been removed; managed library-adoption policies do not exist. */
export function readLibrarySeriesManagement(
  _tx: Prisma.TransactionClient,
  input: Input,
  _invocation: LibraryManagementInvocation,
): Promise<LibraryManagementResult> {
  if (input.expected !== undefined || input.receiptId !== undefined)
    protectLibraryManagement();
  return Promise.resolve(null);
}
