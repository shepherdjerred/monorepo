import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "#generated/prisma/client.ts";
import { TRANSACTION_OPTIONS } from "#infrastructure/prisma-mapping.ts";

export async function retryAgentWriteConflict<T>(
  prisma: PrismaClient,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  try {
    return await prisma.$transaction(write, TRANSACTION_OPTIONS);
  } catch (error) {
    // A P2034 rolls back every write in the transaction. Replay the whole
    // database operation once, including any reads used to compute its writes.
    if (
      !(error instanceof Prisma.PrismaClientKnownRequestError) ||
      error.code !== "P2034"
    ) {
      throw error;
    }
    return prisma.$transaction(write, TRANSACTION_OPTIONS);
  }
}

export function createAgentsDatabase(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
