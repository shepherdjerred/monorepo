import { createContext, useContext } from "react";

export type PromotionTransport = "trpc" | "rest";

export const PromotionTransportContext =
  createContext<PromotionTransport>("trpc");

export function usePromotionTransport(): PromotionTransport {
  return useContext(PromotionTransportContext);
}
