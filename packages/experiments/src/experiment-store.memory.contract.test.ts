import { memoryStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeExperimentStoreContract } from "./experiment-store.contract.ts";
import { createMemoryExperimentStore } from "./store.ts";

describeExperimentStoreContract(
  "memory",
  memoryStoreHarness(() => createMemoryExperimentStore()),
);
