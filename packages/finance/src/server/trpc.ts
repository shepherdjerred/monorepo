import { initTRPC } from "@trpc/server";
import type { PrismaFinanceStore } from "./prisma-store.ts";

export type TrpcContext = {
  readonly store: PrismaFinanceStore;
};

export const t = initTRPC.context<TrpcContext>().create();
