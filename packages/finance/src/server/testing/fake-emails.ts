import type { FinanceEmailRef } from "#generated/prisma/client.ts";
import type { EmailRefDelegate } from "@shepherdjerred/finance/server/grooming/types.ts";
import type { FakeFinanceState } from "./fake-transactions.ts";

export function createEmailDelegate(state: FakeFinanceState): EmailRefDelegate {
  return {
    findMany: (args) => {
      const since = args?.where?.receivedAt?.gte;
      return Promise.resolve(
        [...state.emails.values()].filter(
          (email) =>
            (since === undefined || email.receivedAt >= since) &&
            (args?.where?.transactionId === undefined ||
              email.transactionId === args.where.transactionId),
        ),
      );
    },
    createMany: ({ data }) => {
      let count = 0;
      for (const email of data) {
        if (state.emails.has(email.messageId)) continue;
        const created: FinanceEmailRef = {
          ...email,
          extractedData: { ...email.extractedData },
          id: crypto.randomUUID(),
          threadId: null,
          transactionId: null,
          processedAt: null,
          createdAt: new Date(),
        };
        state.emails.set(email.messageId, created);
        count += 1;
      }
      return Promise.resolve({ count });
    },
    updateMany: ({ where, data }) => {
      let count = 0;
      for (const messageId of where.messageId.in) {
        const email = state.emails.get(messageId);
        if (email === undefined) continue;
        state.emails.set(messageId, { ...email, ...data });
        count += 1;
      }
      return Promise.resolve({ count });
    },
  };
}
