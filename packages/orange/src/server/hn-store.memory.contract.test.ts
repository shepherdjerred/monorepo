import { memoryStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeHnStoreContract } from "#test/hn-store.contract.ts";
import { MemoryHnStore } from "./store-memory.ts";

describeHnStoreContract(
  "memory",
  memoryStoreHarness(() => new MemoryHnStore()),
);
