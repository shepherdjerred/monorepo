import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "#generated/prisma/client.ts";

/** Counts the SQL statements one real transaction sends, including relation reads. */
export function statementCounter(connectionString: string) {
  const client = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
    log: [{ emit: "event", level: "query" }],
  });
  let statements = 0;
  client.$on("query", () => {
    statements += 1;
  });
  return {
    count: async (
      work: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ): Promise<number> => {
      statements = 0;
      await client.$transaction(work);
      return statements;
    },
    close: () => client.$disconnect(),
  };
}
