import type {
  ArchivedDocument as PrismaArchivedDocument,
  Payslip as PrismaPayslip,
} from "#generated/prisma/client.ts";
import type { DocumentDelegates } from "@shepherdjerred/finance/server/documents/delegates.ts";
import { type FakeFinanceState, toJsonValue } from "./fake-transactions.ts";

export function createDocumentDelegates(
  state: Pick<FakeFinanceState, "documents" | "payslips">,
): DocumentDelegates {
  return {
    archivedDocument: {
      findUnique: ({ where }) =>
        Promise.resolve(state.documents.get(where.storageKey) ?? null),
      findMany: ({ where }) =>
        Promise.resolve(
          [...state.documents.values()].filter((row) =>
            where.kind.in.includes(row.kind),
          ),
        ),
      upsert: ({ where, update, create }) => {
        const existing = state.documents.get(where.storageKey);
        const fields = existing === undefined ? create : update;
        const row: PrismaArchivedDocument = {
          id: existing?.id ?? crypto.randomUUID(),
          storageKey: where.storageKey,
          supersedesId: null,
          transactionId: null,
          createdAt: existing?.createdAt ?? new Date(),
          ...fields,
          updatedAt: new Date(),
          metadata: toJsonValue(fields.metadata),
        };
        state.documents.set(where.storageKey, row);
        return Promise.resolve(row);
      },
    },
    payslip: {
      upsert: ({ where, update }) => {
        const key = where.employer_payDate_periodStart_periodEnd;
        const id = JSON.stringify(key);
        const existing = state.payslips.get(id);
        const row: PrismaPayslip = {
          ...key,
          ...update,
          id: existing?.id ?? crypto.randomUUID(),
          lineItems: toJsonValue(update.lineItems),
          createdAt: existing?.createdAt ?? new Date(),
          updatedAt: new Date(),
        };
        state.payslips.set(id, row);
        return Promise.resolve(row);
      },
    },
  };
}
