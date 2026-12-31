import { initTRPC } from "@trpc/server";
import type { FinanceStore } from "./store.ts";

export type TrpcContext = {
  readonly store: FinanceStore;
};

export const t = initTRPC.context<TrpcContext>().create();
