import { memoryStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeIncidentsRepositoryContract } from "#test/incidents-repository.contract.ts";
import { createInMemoryIncidentsRepository } from "#infrastructure/in-memory-repository.ts";

describeIncidentsRepositoryContract(
  "memory",
  memoryStoreHarness(() => createInMemoryIncidentsRepository()),
);
