import { memoryStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeAgentsRepositoryContract } from "#test/agents-repository.contract.ts";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";

describeAgentsRepositoryContract(
  "memory",
  memoryStoreHarness(() => new InMemoryAgentsRepository()),
);
