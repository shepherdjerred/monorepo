import { memoryStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeTestEngineRepositoryContract } from "#test/test-engine-repository.contract.ts";
import { InMemoryTestEngineRepository } from "./repository-memory.ts";

describeTestEngineRepositoryContract(
  "memory",
  memoryStoreHarness(
    (clock) => new InMemoryTestEngineRepository(() => clock.now()),
  ),
);
